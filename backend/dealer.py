"""dealer.py - dealers, admin and image upload (file 4 of 4, added on top of the original three).

Nothing here changes an existing route: the old three files keep behaving exactly as before.
This module only adds what the dealer system, the admin dashboard and product images need.

  dealer path   /api/dealer/...   apply, withdraw, my status, save the image upload key
  admin path    /api/admin/...    login, dashboard counts, applications, verify, posts, users
  shared        verify_allowed()  may this user publish dealer listings?
                require_admin()   is this caller an admin? (Firebase custom claim, checked here)

Security rules, in the same spirit as core.py: the browser is never trusted.
  * The admin check is a Firebase custom claim on the *verified* login token. The claim is only
    ever set by this backend, after a real login with ADMIN_EMAIL / ADMIN_PASSWORD.
  * The dealer check reads dealers/{uid}.verified from the database, not from the request.
  * A dealer application waits for approval; every publish path asks verify_allowed() first.
  * ADMIN_EMAIL, ADMIN_PASSWORD and IMGBB_API_KEY are read from the environment only. They are
    never returned, logged or written to the database. Pictures are proxied THROUGH this API:
    the browser POSTs the bytes to /api/images/upload, never to ImgBB, and the key stays here.
"""

import hashlib
import hmac
import json

import core
from intelligence import events as intelligence_events
from intelligence import action_loop
from intelligence import fraud as fraud_intelligence
from core import Forbidden, NotFound, ServiceUnavailable, Unauthorized, ValidationError

# --------------------------------------------------------------------------- settings

IMG_UPLOAD_LIMIT = 6  # finished product images per post
IMG_MAX_BYTES = 4 * 1024 * 1024  # keep uploads below Vercel's default 4.5 MB request cap
IMG_HOSTS = ("i.ibb.co", "ibb.co")
IMGBB_ENDPOINT = "https://api.imgbb.com/1/upload"
IMG_TIMEOUT = 15  # seconds; a slow image host must not hold a serverless function open
BUSINESS_PROOF_KINDS = ("gst", "license", "shop", "other")
POST_SAMPLE = 500  # posts looked at for the dashboard tables; keeps every dashboard read bounded


def _env(name):
    return (core.os.environ.get(name) or "").strip()


# --------------------------------------------------------------------------- dealer checks


def dealer_record(store, user_id):
    """The dealer row for this user, or an empty dict. Never raises for a missing row."""
    row = store.get(f"dealers/{user_id}")
    return row if isinstance(row, dict) else {}


def publish_blocker(store, user_id):
    """Why this user may not publish a dealer listing right now, or None if they may.

    Same wording the browser shows, so the UI never has to guess.
    """
    row = dealer_record(store, user_id)
    if not row:
        return "Apply as a dealer before posting product listings."
    status = row.get("status")
    if status == "pending":
        return "Your dealer application is still being reviewed."
    if status == "rejected":
        return "Your dealer application was not approved. You can check the reason and re-apply."
    if status == "withdrawn":
        return "Apply as a dealer before posting product listings."
    if status == "approved" and row.get("verified") is True:
        return None
    return "Your dealer account is not verified yet."


def is_verified(store, user_id):
    return publish_blocker(store, user_id) is None


def verified_flags(store, user_ids, limit=200):
    """{uid: True} for verified authors in this bounded set of post owners.

    Read only the requested dealer records. An indexed query for verified=True still returns
    every verified dealer in the database, which grows with the entire marketplace rather than
    with the feed being rendered.
    """
    wanted = list(dict.fromkeys(
        uid for uid in user_ids if isinstance(uid, str) and uid
    ))[:limit]
    verified = {}
    for uid in wanted:
        row = store.get(f"dealers/{uid}")
        if (
            isinstance(row, dict)
            and row.get("verified") is True
            and row.get("status") == "approved"
        ):
            verified[uid] = True
    return verified


def verify_allowed(store, user_id):
    """Publishing a DEALER listing needs approval. Buyers are unaffected."""
    problem = publish_blocker(store, user_id)
    if problem:
        raise Forbidden(problem)


# --------------------------------------------------------------------------- dealer: apply


def _clean_images(store, images, owner):
    """Keep only ImgBB links this user actually uploaded. Anything else is dropped."""
    if images is None:
        return None
    if not isinstance(images, list):
        raise ValidationError("Product images must be a list.")
    if len(images) > IMG_UPLOAD_LIMIT:
        raise ValidationError(f"Add at most {IMG_UPLOAD_LIMIT} product images.")
    out = []
    allowed = _uploaded_urls(store, owner)
    for raw in images:
        url = core.text(raw, "Image link", max_len=300)
        if not _is_imgbb_url(url):
            raise ValidationError("Product images must be uploaded through GoNetwork.")
        if url not in allowed:
            raise ValidationError("That image was not uploaded by you. Please upload it again.")
        if url not in out:
            out.append(url)
    return out


def _uploaded_urls(store, owner):
    rows = store.get(f"uploads/{owner}")
    if not isinstance(rows, dict):
        return set()
    return {row.get("url") for row in rows.values() if isinstance(row, dict) and row.get("url")}


def register_upload(store, user, url):
    """Remember that this user uploaded this picture, so only their own images can be attached."""
    store.set(f"uploads/{user['uid']}/{_hash(url)}", {"url": url, "created": core.now_ms()})


def _hash(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:24]


def _proof(value):
    if value is None or value == "":
        return None
    if not isinstance(value, dict):
        raise ValidationError("Business proof must be a link.")
    url = core.text(value.get("url"), "Business proof link", max_len=300)
    if not url.startswith("https://"):
        raise ValidationError("The business proof link must start with https://.")
    kind = core.text(value.get("kind"), "Proof type", max_len=20, required=False)
    return {"url": url, "kind": kind if kind in BUSINESS_PROOF_KINDS else "other"}


def apply_dealer(store, user, data):
    """A user applies to sell. Re-applying after a rejection is allowed and resets to pending."""
    data = core.require_dict(data)
    core.hit(store, user["uid"], "any")
    core.hit(store, user["uid"], "apply")
    uid = user["uid"]

    business = core.text(data.get("business"), "Business name", min_len=2, max_len=80)
    phone = core.phone(data.get("phone"), required=True)
    location = core.text(data.get("location"), "Location", min_len=2, max_len=80)
    about = core.text(data.get("about"), "About your business", min_len=10, max_len=600, multiline=True)
    proof = _proof(data.get("proof"))
    if not proof:
        raise ValidationError("Add your business proof (for example a GST or shop licence picture).")

    current = dealer_record(store, uid)
    if current.get("status") == "approved":
        raise core.ApiError("Your dealer account is already approved.", 409)
    if current.get("status") == "pending":
        raise core.ApiError("Your application is already being reviewed.", 409)

    now = core.now_ms()
    row = {
        "uid": uid,
        "name": _display_name(store, user),
        "business": business,
        "phone": phone,
        "location": location,
        "about": about,
        "proof": proof,
        "status": "pending",
        "verified": False,
        "created": current.get("created") or now,
        "applied": now,
    }
    # No role change here: applying does not make anyone a dealer. admin_decide_dealer sets
    # users/{uid}/role on approval, which is the only place a role is granted.
    updates = {f"dealers/{uid}": row, f"users/{uid}/updated": now}
    intelligence_events.add_event(updates, "dealer.applied", uid, "dealer", uid)
    store.update(updates)
    return {"status": "pending", "applied": now}


def withdraw_application(store, user, data):
    """Take back an application that has not been decided yet."""
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    uid = user["uid"]
    row = dealer_record(store, uid)
    if not row:
        raise NotFound("You have not applied as a dealer.")
    if row.get("status") == "approved":
        raise core.ApiError("Your dealer account is approved, so there is nothing to withdraw.", 409)
    if row.get("status") != "pending":
        raise core.ApiError("There is no application to withdraw.", 409)
    store.update(
        {
            f"dealers/{uid}/status": "withdrawn",
            f"dealers/{uid}/withdrawn": core.now_ms(),
            f"users/{uid}/role": "buyer",
        }
    )
    return {"ok": True, "status": "withdrawn"}


def verified_dealer_directory(store, user, data):
    """Return a small public profile for verified dealers only; never expose proof or phone."""
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    rows = store.recent("dealers", 200)
    items = []
    for uid, row in (rows.items() if isinstance(rows, dict) else []):
        if not isinstance(row, dict):
            continue
        if row.get("status") != "approved" or row.get("verified") is not True:
            continue
        items.append({
            "uid": str(uid),
            "name": str(row.get("name") or "GoNetwork dealer")[:80],
            "business": str(row.get("business") or "Verified business")[:80],
            "location": str(row.get("location") or "")[:80],
            "about": str(row.get("about") or "")[:240],
            "verified": True,
        })
    items.sort(key=lambda item: (item["business"].casefold(), item["location"].casefold()))
    return {"items": items[:50], "count": min(len(items), 50),
            "note": "Only approved and verified dealer profiles are shown. Verification is not a guarantee of product quality or transaction safety."}


def my_dealer(store, user, data):
    """Application status, for the status tracker and the verified badge."""
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    row = dealer_record(store, user["uid"])
    if not row:
        return {"applied": False, "status": "none", "verified": False}
    return {
        "applied": True,
        "status": row.get("status", "pending"),
        "verified": row.get("verified") is True,
        "business": row.get("business", ""),
        "applied_at": row.get("applied"),
        "decided": row.get("decided"),
        "note": row.get("note", ""),
        "can_publish": publish_blocker(store, user["uid"]) is None,
    }


def _display_name(store, user):
    profile = store.get(f"users/{user['uid']}")
    profile = profile if isinstance(profile, dict) else {}
    email = user.get("email") or ""
    return str(
        profile.get("name")
        or profile.get("business")
        or user.get("name")
        or (email.split("@")[0] if email else "GoNetwork user")
    )[:80]


# --------------------------------------------------------------------------- images


def sniff_image(body):
    """The real type of the bytes, not the type the browser claims. None means 'not a picture'."""
    if not isinstance(body, (bytes, bytearray)) or len(body) < 12:
        return None
    if body[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if body[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if body[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "image/webp"
    return None


def image_upload_rules(store, user, data):
    """What the picker may offer: type, size, count. No endpoint and no key on purpose."""
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    return {
        "max_bytes": IMG_MAX_BYTES,
        "max_images": IMG_UPLOAD_LIMIT,
        "accept": "image/jpeg,image/png,image/webp,image/gif",
        "configured": bool(_env("IMGBB_API_KEY")),
    }


def image_upload(store, user, body):
    """Picture upload, proxied through this API.

    The page POSTs the raw image bytes here. This server checks the login, the rate limit, the
    real file type (from the bytes, never the header), and the size, then forwards the picture to
    ImgBB with IMGBB_API_KEY. The key never leaves the server and the browser never talks to a
    third party, so nothing has to be added to the Content-Security-Policy.
    """
    core.hit(store, user["uid"], "any")
    core.hit(store, user["uid"], "upload")

    body = body if isinstance(body, (bytes, bytearray)) else b""
    if not body:
        raise ValidationError("The picture is empty.")
    if len(body) > IMG_MAX_BYTES:
        raise ValidationError("That picture is too large. The limit is 4 MB.")
    kind = sniff_image(body)
    if kind is None:
        raise ValidationError("Use a JPG, PNG, WebP or GIF picture.")

    key = _env("IMGBB_API_KEY")
    if not key:
        raise core.ServiceUnavailable("Image uploads are not set up yet.")

    url = _post_to_imgbb(key, body, kind)
    register_upload(store, user, url)
    return {"url": url, "kind": kind, "bytes": len(body)}


def _post_to_imgbb(key, body, kind):
    """One HTTPS POST to ImgBB, with a timeout and a clear error. Never returns its message raw."""
    import base64
    import urllib.error
    import urllib.parse
    import urllib.request

    ext = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}[kind]
    payload = urllib.parse.urlencode(
        {"key": key, "image": base64.b64encode(bytes(body)).decode("ascii"), "name": "gonetwork"}
    ).encode()
    request = urllib.request.Request(
        IMGBB_ENDPOINT,
        data=payload,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=IMG_TIMEOUT) as response:
            answer = json.loads(response.read().decode("utf-8", "replace") or "{}")
    except urllib.error.HTTPError as exc:
        core.log.warning("ImgBB refused an upload (%s, %s bytes)", exc.code, len(body))
        raise ServiceUnavailable("The image service refused that picture. Please try again.")
    except (urllib.error.URLError, TimeoutError, OSError):
        core.log.warning("ImgBB was unreachable", exc_info=True)
        raise ServiceUnavailable("The image service is not reachable right now. Please try again.")
    except ValueError:
        core.log.warning("ImgBB returned a body that was not JSON")
        raise ServiceUnavailable("The image service answered unexpectedly. Please try again.")

    data = answer.get("data") if isinstance(answer, dict) else None
    url = data.get("url") if isinstance(data, dict) else None
    if not isinstance(url, str) or not _is_imgbb_url(url):
        core.log.warning("ImgBB answered without a usable url")
        raise ServiceUnavailable("The image service answered unexpectedly. Please try again.")
    if not url.lower().endswith("." + ext):
        core.log.warning("ImgBB returned an unexpected extension for %s", kind)
    return url


def _is_imgbb_url(url):
    if not url.startswith("https://") or len(url) > 300:
        return False
    host = url.split("//", 1)[1].split("/", 1)[0].lower()
    return any(host == h or host.endswith("." + h) for h in IMG_HOSTS)


def attach_images(store, user, data):
    """Change the pictures on a post you own. Only your own ImgBB uploads are accepted."""
    data = core.require_dict(data)
    post_id = core.key(data.get("id"))
    core.hit(store, user["uid"], "edit")
    post = store.get(f"posts/{post_id}")
    if not isinstance(post, dict):
        raise NotFound("That post no longer exists.")
    if post.get("uid") != user["uid"]:
        raise Forbidden("You can only change the pictures on your own post.")
    images = _clean_images(store, data.get("images"), user["uid"]) or []
    store.update({f"posts/{post_id}/images": images or None, f"posts/{post_id}/updated": core.now_ms()})
    return {"ok": True, "images": images}


# --------------------------------------------------------------------------- admin


def require_admin(user):
    """Admin means a verified login token that carries the admin custom claim.

    main.py applies this to every /api/admin/... route before the handler runs, so no handler
    depends on remembering it. It stays here because it is the rule, not the wiring.
    """
    if not isinstance(user, dict) or user.get("admin") is not True:
        raise Forbidden("Admins only.")
    return True


def _admin_credentials():
    return _env("ADMIN_EMAIL").lower(), _env("ADMIN_PASSWORD")


def _configured():
    email, password = _admin_credentials()
    return bool(email and password)


def _same(a, b):
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def admin_login(store, user, data):
    """The admin signs in with their own Firebase account, then proves it with ADMIN_EMAIL/PASSWORD.

    On success the backend sets `admin: true` as a custom claim on that account, so every later
    admin request is authorised by Firebase itself (and the claim can be revoked at any time).
    Nothing about the credentials is stored in the database except the audit row below.
    """
    data = core.require_dict(data)
    core.hit(store, user["uid"], "any")
    core.hit(store, user["uid"], "admin-login")
    if not _configured():
        raise core.ServiceUnavailable("The admin login is not set up yet.")

    email = core.text(data.get("email"), "Email", max_len=200).lower()
    password = data.get("password")
    if not isinstance(password, str) or not password or len(password) > 200:
        raise ValidationError("Password is required.")

    expected_email, expected_password = _admin_credentials()
    ok_email = _same(email, expected_email)
    ok_password = _same(password, expected_password)
    if not (ok_email and ok_password):
        # Same answer for both cases, so the form cannot be used to discover the admin address.
        core.log.warning("Admin login refused for uid %s", user["uid"])
        store.set(
            f"adminAudit/{core.new_key()}",
            {"action": "login_refused", "uid": user["uid"], "created": core.now_ms()},
        )
        raise Unauthorized("Those admin details are not correct.")

    if (user.get("email") or "").lower() != expected_email:
        raise Forbidden("Sign in with the admin account itself, then enter the admin password.")

    core.set_admin_claim(user["uid"], True)
    _audit(store, user, "login", "")
    return {"admin": True, "claim": True}


def admin_logout(store, user, data):
    require_admin(user)
    core.require_dict(data or {})
    core.set_admin_claim(user["uid"], False)
    _audit(store, user, "logout", "")
    return {"admin": False, "claim": False}


def _audit(store, user, action, target):
    store.set(
        f"adminAudit/{core.new_key()}",
        {
            "action": action,
            "by": user["uid"],
            "target": str(target)[:80],
            "created": core.now_ms(),
        },
    )


def _count(rows):
    return len(rows) if isinstance(rows, dict) else 0


def _matching(store, path, child, value):
    """Use an indexed Firebase query when available; keep simple test stores compatible."""
    query = getattr(store, "matching", None)
    if callable(query):
        return query(path, child, value)
    rows = store.get(path) or {}
    return {
        key: row
        for key, row in (rows.items() if isinstance(rows, dict) else [])
        if isinstance(row, dict) and row.get(child) == value
    }


def _count_of(store, path):
    """Exact record count for a path, using the store's cheap shallow read when it has one.

    FirebaseStore.count() fetches keys only; the in-memory test store simply counts its dict.
    Either way the dashboard shows a real total without downloading the table.
    """
    cheap = getattr(store, "count", None)
    if callable(cheap):
        return cheap(path)
    return _count(store.get(path))


def admin_stats(store, user, data):
    require_admin(user)
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")

    approved = _matching(store, "dealers", "status", "approved")
    pending = _matching(store, "dealers", "status", "pending")
    rejected = _matching(store, "dealers", "status", "rejected")
    open_reports = _matching(store, "moderationReports", "status", "open")
    return {
        "users": _count_of(store, "users"),
        "posts": _count_of(store, "posts"),
        "dealers": len(approved),
        "pendingApplications": len(pending),
        "rejectedApplications": len(rejected),
        "groupBuys": _count_of(store, "groupBuys"),
        "openReports": len(open_reports),
    }


def admin_applications(store, user, data):
    """Dealer applications, newest first, with the business proof link the admin must judge."""
    require_admin(user)
    data = core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    wanted = core.text(data.get("status"), "Status", max_len=20, required=False) or "pending"
    if wanted not in ("pending", "approved", "rejected", "withdrawn", "all"):
        raise ValidationError("Unknown application status.")

    if wanted == "all":
        recent_by = getattr(store, "recent_by", None)
        rows = recent_by("dealers", "applied", 100) if callable(recent_by) else store.get("dealers")
    else:
        rows = _matching(store, "dealers", "status", wanted)
    candidates = [
        (uid, row)
        for uid, row in (rows.items() if isinstance(rows, dict) else [])
        if isinstance(row, dict)
    ]
    candidates.sort(key=lambda item: int(item[1].get("applied") or 0), reverse=True)

    # The dashboard returns at most 100 applications. Do not perform profile reads for rows that
    # will be discarded after sorting; this keeps the request's database work bounded.
    out = []
    for uid, row in candidates[:100]:
        profile = store.get(f"users/{uid}") or {}
        out.append(
            {
                "uid": uid,
                "name": row.get("name", ""),
                "business": row.get("business", ""),
                "phone": row.get("phone", ""),
                "location": row.get("location", ""),
                "about": row.get("about", ""),
                "proof": row.get("proof") if isinstance(row.get("proof"), dict) else None,
                "status": row.get("status", ""),
                "verified": row.get("verified") is True,
                "applied": row.get("applied"),
                "decided": row.get("decided"),
                "note": row.get("note", ""),
                "email": profile.get("email", "") if isinstance(profile, dict) else "",
                # Post totals are available from /api/admin/posts when an admin needs them.
            }
        )
    return {"applications": out, "status": wanted}


def admin_decide_dealer(store, user, data):
    """Approve or reject one application. Approval is the only thing that sets verified=True."""
    require_admin(user)
    data = core.require_dict(data)
    core.hit(store, user["uid"], "any")
    target = core.uid(data.get("uid"), "Dealer")
    decision = core.text(data.get("decision"), "Decision", max_len=20)
    if decision not in ("approve", "reject"):
        raise ValidationError("Decision must be approve or reject.")
    note = core.text(data.get("note"), "Note", max_len=300, multiline=True, required=False)

    row = dealer_record(store, target)
    if not row:
        raise NotFound("That dealer application no longer exists.")
    if row.get("status") == "withdrawn":
        raise core.ApiError("That applicant withdrew the application.", 409)

    approved = decision == "approve"
    now = core.now_ms()
    before_suite = action_loop.run_analyzer_suite(store, target, now_ms=now)
    updates = {
        f"dealers/{target}/status": "approved" if approved else "rejected",
        f"dealers/{target}/verified": approved,
        f"dealers/{target}/decided": now,
        f"dealers/{target}/note": note,
        f"users/{target}/verified": approved,
        f"users/{target}/role": "dealer" if approved else "buyer",
        f"users/{target}/updated": now,
    }
    # Existing dealer listings cache the badge flag. Keep it aligned with the authoritative
    # application decision so a rejected/revoked dealer loses the badge on every old post.
    matching = getattr(store, "matching", None)
    posts = matching("posts", "uid", target) if callable(matching) else (store.get("posts") or {})
    refreshed_posts = 0
    if isinstance(posts, dict):
        for post_id, post in posts.items():
            if isinstance(post, dict) and post.get("uid") == target and post.get("type") == "Dealer":
                updates[f"posts/{post_id}/verified"] = approved
                refreshed_posts += 1
    intelligence_events.add_event(updates, "dealer.approved" if approved else "dealer.rejected",
                                  user["uid"], "dealer", target)
    store.update(updates)
    _audit(store, user, "dealer_" + decision, target)
    after_suite = action_loop.run_analyzer_suite(store, target, now_ms=core.now_ms())

    # Re-read persisted state after the admin decision; do not report success based only
    # on the write request returning without an exception.
    saved_dealer = dealer_record(store, target)
    saved_user = store.get(f"users/{target}") or {}
    saved_posts = _matching(store, "posts", "uid", target)
    dealer_posts = [post for post in saved_posts.values()
                    if isinstance(post, dict) and post.get("type") == "Dealer"]
    checks = {
        "dealer_status_persisted": saved_dealer.get("status") == ("approved" if approved else "rejected"),
        "dealer_verified_flag_persisted": saved_dealer.get("verified") is approved,
        "user_verified_flag_persisted": isinstance(saved_user, dict) and saved_user.get("verified") is approved,
        "all_listing_badges_synced": all(post.get("verified") is approved for post in dealer_posts),
        "dealer_listing_risk_metric_reduced": (
            action_loop.verify_metric_reduction(
                before_suite, after_suite, "verifiedDealerListings"
            )["verified"] if not approved else
            after_suite.get("metrics", {}).get("dealerStatus") == "approved"
        ),
        "pre_action_analyzer_suite_completed": before_suite.get("ok") is True,
        "post_action_analyzer_suite_completed": after_suite.get("ok") is True,
    }
    verification = action_loop.verify_checks(checks)
    return {"ok": verification["verified"], "actionApplied": True, "verification": verification,
            "analyzerSuite": {"before": before_suite, "after": after_suite},
            "uid": target, "verified": approved, "status": "approved" if approved else "rejected",
            "updatedListings": refreshed_posts}


def admin_posts(store, user, data):
    """Recent posts, with the author's verification state, for the moderation table."""
    require_admin(user)
    data = core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    limit = core.whole(data.get("limit") or 50, "Limit", 1, 100)
    reports = _matching(store, "moderationReports", "status", "open")
    by_post = {}
    for row in (reports.values() if isinstance(reports, dict) else []):
        if isinstance(row, dict):
            by_post[row.get("postId")] = by_post.get(row.get("postId"), 0) + 1

    recent = store.recent("posts", limit)
    authors = verified_flags(store, [p.get("uid") for p in recent.values() if isinstance(p, dict)])
    out = []
    for key, post in (recent.items() if isinstance(recent, dict) else []):
        if not isinstance(post, dict):
            continue
        out.append(
            {
                "id": key,
                "uid": post.get("uid", ""),
                "author": post.get("author", ""),
                "type": post.get("type", "Buyer"),
                "product": post.get("product", ""),
                "category": post.get("category", ""),
                "location": post.get("location", ""),
                "targetPrice": post.get("targetPrice", ""),
                "created": post.get("created"),
                "verified": bool(authors.get(post.get("uid"))),
                "verificationStatus": post.get("verificationStatus", "not_checked"),
                "verificationFlags": (store.get(f"listingChecks/{key}") or {}).get("flags", []),
                "images": post.get("images") if isinstance(post.get("images"), list) else [],
                "openReports": by_post.get(key, 0),
            }
        )
    out.sort(key=lambda item: int(item.get("created") or 0), reverse=True)
    return {"posts": out}


def admin_delete_post(store, user, data):
    """Remove an inappropriate post. Allowed for an admin even though it is not their own."""
    require_admin(user)
    post_id = core.key(core.require_dict(data).get("id"))
    core.hit(store, user["uid"], "any")
    post = store.get(f"posts/{post_id}")
    if not isinstance(post, dict):
        raise NotFound("That post no longer exists.")
    reason = core.text(data.get("reason"), "Reason", max_len=300, required=False)
    linked_reports = _matching(store, "moderationReports", "postId", post_id)
    target_uid = post.get("uid") if isinstance(post.get("uid"), str) else user["uid"]
    before_suite = action_loop.run_analyzer_suite(store, target_uid, post_id, core.now_ms())
    updates = {
        f"posts/{post_id}": None,
        f"listingChecks/{post_id}": None,
        f"moderationLog/{core.new_key()}": {
            "action": "delete_post",
            "postId": post_id,
            "author": post.get("uid", ""),
            "by": user["uid"],
            "reason": reason,
            "created": core.now_ms(),
        },
    }
    # Removing the reported listing resolves its attached open reports as part of the
    # same admin operation, rather than leaving orphaned reports in an open state.
    now = core.now_ms()
    for report_id, report in linked_reports.items():
        if isinstance(report, dict) and report.get("status") == "open":
            updates[f"moderationReports/{report_id}/status"] = "closed"
            updates[f"moderationReports/{report_id}/closed"] = now
            updates[f"moderationReports/{report_id}/resolution"] = "listing_removed"
    intelligence_events.add_event(
        updates, "listing.deleted", user["uid"], "listing", post_id
    )
    store.update(updates)
    remaining_reports = _matching(store, "moderationReports", "postId", post_id)
    open_remaining = sum(1 for row in remaining_reports.values()
                         if isinstance(row, dict) and row.get("status") == "open")
    after_suite = action_loop.run_analyzer_suite(store, target_uid, post_id, core.now_ms())
    verification = action_loop.verify_checks({
        "listing_removed": store.get(f"posts/{post_id}") is None,
        "linked_reports_resolved": open_remaining == 0,
        "open_report_risk_metric_not_increased": action_loop.verify_metric_reduction(
            before_suite, after_suite, "openReportsForListing"
        )["verified"],
        "pre_action_analyzer_suite_completed": before_suite.get("ok") is True,
        "post_action_analyzer_suite_completed": after_suite.get("ok") is True,
    })
    return {"ok": verification["verified"], "actionApplied": True,
            "verification": verification, "analyzerSuite": {"before": before_suite, "after": after_suite},
            "postId": post_id}


def _post_authors(store, sample):
    """Every post owner (and author name), capped, so the user table needs no extra searches.

    One pass over a sample of recent posts is enough to find the people who actually post, and
    it keeps the admin dashboard cheap on a large database.
    """
    owners = {}
    recent = store.recent("posts", sample)
    for post in (recent.values() if isinstance(recent, dict) else []):
        if isinstance(post, dict) and post.get("uid"):
            owners[post["uid"]] = str(post.get("author") or "")[:80]
    return owners


def admin_users(store, user, data):
    """Recent users with their role and verification state, without downloading the full user tree."""
    require_admin(user)
    data = core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    limit = core.whole(data.get("limit") or 50, "Limit", 1, 100)

    recent_by = getattr(store, "recent_by", None)
    if callable(recent_by):
        users = recent_by("users", "updated", limit)
    else:
        users = store.get("users") or {}
    rows = []
    for uid, profile in (users.items() if isinstance(users, dict) else []):
        if not isinstance(profile, dict):
            continue
        # The list is capped before per-user lookups, so database work is bounded by the page size.
        dealer = store.get(f"dealers/{uid}") or {}
        dealer = dealer if isinstance(dealer, dict) else {}
        rows.append(
            {
                "uid": uid,
                "name": profile.get("name", ""),
                "email": profile.get("email", ""),
                "location": profile.get("location", ""),
                "role": profile.get("role", "buyer"),
                "verified": dealer.get("verified") is True,
                "dealerStatus": dealer.get("status", "none"),
                "created": profile.get("created") or profile.get("updated"),
            }
        )
    rows.sort(key=lambda item: int(item.get("created") or 0), reverse=True)
    return {"users": rows[:limit]}


def admin_fraud_assessment(store, user, data):
    """Explainable, read-only risk assessment for one account; never enforces penalties."""
    require_admin(user)
    data = core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    target = core.uid(data.get("uid"), "User")
    posts = store.recent("posts", fraud_intelligence.MAX_POST_SAMPLE)
    reports = _matching(store, "moderationReports", "status", "open")
    return fraud_intelligence.assess_user(target, posts, reports, core.now_ms())


def admin_delete_user(store, user, data):
    """Disable (not erase) an account: posts are removed, the login is disabled, data is kept.

    Disabling rather than deleting keeps the audit trail and is reversible from Firebase Auth.
    """
    require_admin(user)
    data = core.require_dict(data)
    target = core.uid(data.get("uid"), "User")
    core.hit(store, user["uid"], "any")
    if target == user["uid"]:
        raise ValidationError("You can't disable your own admin account.")
    reason = core.text(data.get("reason"), "Reason", max_len=300, required=False)

    matching = getattr(store, "matching", None)
    if callable(matching):
        posts = matching("posts", "uid", target)
    else:
        posts = store.get("posts") or {}
    removed = [
        key
        for key, post in (posts.items() if isinstance(posts, dict) else [])
        if isinstance(post, dict) and post.get("uid") == target
    ]
    updates = {f"posts/{key}": None for key in removed}
    more = _count_of(store, "posts") > POST_SAMPLE
    updates[f"adminLog/{core.new_key()}"] = {
        "action": "disable_user",
        "uid": target,
        "by": user["uid"],
        "reason": reason,
        "removedPosts": len(removed),
        "created": core.now_ms(),
    }
    updates[f"users/{target}/disabled"] = True
    # Disable Firebase Auth first. If that fails, do not leave a database-only disabled flag
    # that the token verifier does not enforce. A later database failure is safe: the account
    # remains disabled and the admin can retry the cleanup.
    core.disable_account(target)
    store.update(updates)
    return {"ok": True, "removedPosts": len(removed), "sampled": more}


def admin_rebuild_group_index(store, user, data):
    """One-off: fill `userGroups/{uid}/{groupId}` from the existing `groupMembers` rows.

    The index is written on every join/leave from now on, but people who joined before that
    change have no row, and without this they would keep falling back to one read per group.
    Idempotent and safe to run twice: it only ever SETS a row that should already exist, and it
    never removes one (a member who left after the backfill would be re-added only if their
    `groupMembers` row is still there - which is exactly what the row means).

    Admin only, and rate-limited like every other admin action."""
    require_admin(user)
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")

    members = store.get("groupMembers") or {}
    if not isinstance(members, dict):
        members = {}

    writes = {}
    users_seen = 0
    for group_id, people in members.items():
        if not isinstance(people, dict):
            continue
        users_seen += 1
        for uid in people:
            if not isinstance(uid, str) or not uid:
                continue
            path = f"userGroups/{uid}/{group_id}"
            writes[path] = True
            if len(writes) >= 4000:  # keep one serverless request bounded
                break
        if len(writes) >= 4000:
            break

    if writes:
        store.update(writes)
    return {"ok": True, "indexed": len(writes), "groupsScanned": users_seen, "truncated": len(writes) >= 4000}


def admin_reports(store, user, data):
    """Reported content, so the dashboard can show what needs a decision."""
    require_admin(user)
    core.require_dict(data or {})
    core.hit(store, user["uid"], "any")
    rows = _matching(store, "moderationReports", "status", "open")
    candidates = [
        (key, row)
        for key, row in (rows.items() if isinstance(rows, dict) else [])
        if isinstance(row, dict) and row.get("status") == "open"
    ]
    candidates.sort(key=lambda item: int(item[1].get("created") or 0), reverse=True)

    # Bound database reads as well as the response size. Fetching each post before slicing the
    # result made this endpoint perform one extra read for every historical open report.
    out = []
    for key, row in candidates[:100]:
        post_id = row.get("postId")
        post = store.get(f"posts/{post_id}") if isinstance(post_id, str) and post_id else None
        out.append(
            {
                "id": key,
                "postId": post_id or "",
                "reporter": row.get("reporter", ""),
                "reason": row.get("reason", ""),
                "created": row.get("created"),
                "post": (
                    {
                        "product": post.get("product", ""),
                        "author": post.get("author", ""),
                        "uid": post.get("uid", ""),
                    }
                    if isinstance(post, dict)
                    else None
                ),
            }
        )
    return {"reports": out}


def admin_close_report(store, user, data):
    require_admin(user)
    data = core.require_dict(data)
    report_id = core.key(data.get("id"))
    core.hit(store, user["uid"], "any")
    report = store.get(f"moderationReports/{report_id}")
    if not isinstance(report, dict):
        raise NotFound("That report no longer exists.")
    post_id = report.get("postId")
    before_rows = _matching(store, "moderationReports", "postId", post_id) if post_id else {report_id: report}
    before_open = sum(1 for row in before_rows.values()
                      if isinstance(row, dict) and row.get("status") == "open")
    target_post = store.get("posts/" + post_id) if isinstance(post_id, str) and post_id else None
    target_uid = target_post.get("uid") if isinstance(target_post, dict) and isinstance(target_post.get("uid"), str) else report.get("reporter") or user["uid"]
    before_suite = action_loop.run_analyzer_suite(store, target_uid, post_id, core.now_ms())
    store.update(
        {
            f"moderationReports/{report_id}/status": "closed",
            f"moderationReports/{report_id}/closed": core.now_ms(),
        }
    )
    _audit(store, user, "close_report", report_id)
    saved = store.get(f"moderationReports/{report_id}")
    after_rows = _matching(store, "moderationReports", "postId", post_id) if post_id else {report_id: saved}
    after_open = sum(1 for row in after_rows.values()
                     if isinstance(row, dict) and row.get("status") == "open")
    after_suite = action_loop.run_analyzer_suite(store, target_uid, post_id, core.now_ms())
    reduction = action_loop.verify_reduction(before_open, after_open)
    verification = action_loop.verify_checks({
        "target_report_findings_reduced": reduction["verified"],
        "open_report_risk_metric_not_increased": action_loop.verify_metric_reduction(
            before_suite, after_suite, "openReportsForListing"
        )["verified"],
        "pre_action_analyzer_suite_completed": before_suite.get("ok") is True,
        "post_action_analyzer_suite_completed": after_suite.get("ok") is True,
    })
    verification.update({
        "findingsBefore": reduction["findingsBefore"],
        "findingsAfter": reduction["findingsAfter"],
        "resolved": reduction["resolved"],
        "improved": reduction["improved"],
    })
    return {"ok": verification["verified"], "actionApplied": True,
            "verification": verification, "analyzerSuite": {"before": before_suite, "after": after_suite},
            "reportId": report_id}
