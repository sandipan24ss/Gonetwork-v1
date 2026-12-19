"""Geohash helpers for the opt-in nearby discovery index.

The index stores one row at nearbyGeo/{geohash-prefix}/{uid}. Prefix precision 3
keeps bucket fan-out modest; exact haversine filtering remains authoritative.
"""
import math

PRECISION = 3
LAT_STEP_KM = 8.0


def encode(latitude, longitude, precision=PRECISION):
    """Return a standard geohash; coordinates are already rounded before indexing."""
    if not math.isfinite(float(latitude)) or not math.isfinite(float(longitude)):
        raise ValueError("Coordinates must be finite.")
    if not -90 <= float(latitude) <= 90 or not -180 <= float(longitude) <= 180:
        raise ValueError("Coordinates are out of range.")
    if not isinstance(precision, int) or not 1 <= precision <= 12:
        raise ValueError("Invalid geohash precision.")
    latitude, longitude = float(latitude), float(longitude)
    alphabet = "0123456789bcdefghjkmnpqrstuvwxyz"
    lat = [-90.0, 90.0]
    lon = [-180.0, 180.0]
    bits = [16, 8, 4, 2, 1]
    even = True
    bit = ch = 0
    out = []
    while len(out) < precision:
        if even:
            mid = (lon[0] + lon[1]) / 2
            if longitude >= mid:
                ch |= bits[bit]
                lon[0] = mid
            else:
                lon[1] = mid
        else:
            mid = (lat[0] + lat[1]) / 2
            if latitude >= mid:
                ch |= bits[bit]
                lat[0] = mid
            else:
                lat[1] = mid
        even = not even
        if bit < 4:
            bit += 1
        else:
            out.append(alphabet[ch])
            bit = ch = 0
    return "".join(out)


def covering_prefixes(latitude, longitude, radius_km, precision=PRECISION):
    """Sample a conservative bounding box at < half-cell spacing, including dateline wrap."""
    lat_delta = radius_km / 110.574
    lat_min = max(-90.0, latitude - lat_delta)
    lat_max = min(90.0, latitude + lat_delta)
    # Use the smallest cosine across the latitude band so the longitude box remains conservative.
    cos_lat = max(0.01, min(abs(math.cos(math.radians(lat_min))),
                            abs(math.cos(math.radians(lat_max))),
                            abs(math.cos(math.radians(latitude)))))
    # If the radius reaches either pole, every longitude can be within range
    # by travelling over the pole; a narrower longitude box would miss users.
    if lat_min <= -90.0 or lat_max >= 90.0:
        lon_delta = 180.0
    else:
        lon_delta = min(180.0, radius_km / (111.320 * cos_lat))
    lat_count = max(1, int(math.ceil((lat_max - lat_min) * 110.574 / LAT_STEP_KM)))
    # At high latitudes, a geohash longitude cell becomes physically narrow.
    # Sampling only every LAT_STEP_KM can skip entire cells near the poles, so
    # cap the angular step at half the actual geohash cell width as well.
    longitude_bits = (precision * 5 + 1) // 2
    half_cell_degrees = 180.0 / (2 ** longitude_bits)
    lon_step_deg = min(LAT_STEP_KM / (111.320 * cos_lat), half_cell_degrees)
    lon_count = max(1, int(math.ceil((2 * lon_delta) / lon_step_deg)))
    # Avoid pathological work near the poles; the caller can retry with a smaller radius.
    if (lat_count + 1) * (lon_count + 1) > 10000:
        raise ValueError("Search area is too large to index safely.")
    prefixes = set()
    for i in range(lat_count + 1):
        lat = lat_min + (lat_max - lat_min) * i / lat_count
        for j in range(lon_count + 1):
            lon = longitude - lon_delta + (2 * lon_delta) * j / lon_count
            lon = ((lon + 180.0) % 360.0) - 180.0
            prefixes.add(encode(lat, lon, precision))
            if len(prefixes) > 256:
                raise ValueError("Search area is too large to index safely.")
    return sorted(prefixes)
