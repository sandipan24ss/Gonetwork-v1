from intelligence import geospatial


def test_geospatial_clusters_aggregate_only_opted_in_users_and_hide_identifiers():
    posts = [
        {"uid": "u1", "type": "Buyer", "category": "Food"},
        {"uid": "u2", "type": "Buyer", "category": "Food"},
        {"uid": "u3", "type": "Dealer", "category": "Food"},
        {"uid": "paused", "type": "Buyer", "category": "Food"},
    ]
    locations = {
        "u1": {"geohash": "ttb123", "consent": True, "latitude": 26.8, "longitude": 88.7},
        "u2": {"geohash": "ttb456", "consent": True, "latitude": 26.9, "longitude": 88.8},
        "u3": {"geohash": "ttb789", "consent": True, "latitude": 26.7, "longitude": 88.6},
        "paused": {"geohash": "ttb000", "consent": False},
    }
    result = geospatial.cluster_market(posts, locations)
    assert result["count"] == 1
    cluster = result["clusters"][0]
    assert cluster["cell"] == "ttb"
    assert cluster["userCount"] == 3
    assert cluster["buyerDemand"] == 2 and cluster["dealerSupply"] == 1
    assert cluster["demandSupplyGap"] == 1
    assert "latitude" not in str(result) and "longitude" not in str(result)
    assert all(uid not in str(result) for uid in locations)


def test_geospatial_clusters_suppress_cells_below_three_users():
    posts = [{"uid": "u1"}, {"uid": "u2"}]
    locations = {
        "u1": {"geohash": "ttb123", "consent": True},
        "u2": {"geohash": "ttb456", "consent": True},
    }
    result = geospatial.cluster_market(posts, locations)
    assert result["clusters"] == [] and result["count"] == 0


def test_geospatial_clusters_ignore_invalid_hashes_and_duplicate_authors():
    posts = [{"uid": "u1"}, {"uid": "u1"}, {"uid": "u2"}, {"uid": "u3"}]
    locations = {
        "u1": {"geohash": "ttb123", "consent": True},
        "u2": {"geohash": "bad!", "consent": True},
        "u3": {"geohash": "ttb789", "consent": True},
    }
    result = geospatial.cluster_market(posts, locations)
    assert result["count"] == 0
