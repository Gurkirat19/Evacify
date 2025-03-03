#********************************
from flask import Flask, request, jsonify, render_template
import osmnx as ox
import networkx as nx
import math

app = Flask(__name__)



WILDFIRE_LAT = 37.76
WILDFIRE_LON = -122.45
DANGER_RADIUS = 500
NETWORK_DIST = 10000


def distance_m(lat1, lon1, lat2, lon2):
    return ox.distance.great_circle(lat1, lon1, lat2, lon2)


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/safe-route", methods=["POST"])
def safe_route():
    data = request.get_json()
    try:
        user_lat = float(data.get("lat"))
        user_lon = float(data.get("lon"))
    except (TypeError, ValueError):
        return jsonify({"error": "Missing or invalid user location"}), 400

    try:
        graph = ox.graph_from_point((user_lat, user_lon), dist=NETWORK_DIST, network_type='drive')
    except Exception as e:
        return jsonify({"error": f"Graph creation error: {e}"}), 500

    # Remove dangerous nodes
    nodes_to_remove = []
    for n, node_data in graph.nodes(data=True):
        node_lat = node_data.get("y")
        node_lon = node_data.get("x")
        if distance_m(node_lat, node_lon, WILDFIRE_LAT, WILDFIRE_LON) < DANGER_RADIUS:
            nodes_to_remove.append(n)
    graph.remove_nodes_from(nodes_to_remove)

    try:
        user_node = ox.nearest_nodes(graph, user_lon, user_lat)
    except Exception as e:
        return jsonify({"error": f"User node not found in safe graph: {e}"}), 500

    # Find safe destination (farthest from wildfire)
    safe_node = None
    max_distance = -1
    for n, node_data in graph.nodes(data=True):
        node_lat = node_data.get("y")
        node_lon = node_data.get("x")
        d = distance_m(node_lat, node_lon, WILDFIRE_LAT, WILDFIRE_LON)
        if d > max_distance:
            max_distance = d
            safe_node = n

    if safe_node is None:
        return jsonify({"error": "No safe destination found."}), 500

    try:
        route = nx.shortest_path(graph, user_node, safe_node, weight="length")
    except Exception as e:
        return jsonify({"error": f"No route found: {e}"}), 500

    route_coords = []
    for n in route:
        node_data = graph.nodes[n]
        route_coords.append([node_data["y"], node_data["x"]])

    safe_dest = [graph.nodes[safe_node]["y"], graph.nodes[safe_node]["x"]]

    return jsonify({
        "route": route_coords,
        "safe_destination": safe_dest,
        "wildfire": [WILDFIRE_LAT, WILDFIRE_LON],
        "user_location": [user_lat, user_lon]  # Include user location
    })

if __name__ == "_main_":
    app.run(debug=True)