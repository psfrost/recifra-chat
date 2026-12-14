import json
from datetime import date
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory
from werkzeug.exceptions import BadRequest, RequestEntityTooLarge

from analysis import analyze

frontend = Path(__file__).resolve().parents[1] / "frontend"
app = Flask(__name__, static_folder=frontend, static_url_path="/assets")
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024 * 1024


@app.get("/")
def index():
    return send_from_directory(frontend, "index.html")


@app.errorhandler(RequestEntityTooLarge)
def file_too_large(_error):
    return jsonify(error="Request exceeds 64 MiB"), 413


@app.post("/api/analyze")
def analyze_export():
    try:
        if request.mimetype == "application/json":
            data = request.get_json()
        else:
            upload = request.files.get("file")
            if upload is None:
                return jsonify(error="Upload the Telegram JSON in the file field"), 400
            data = json.load(upload.stream)

        offset = request.args.get("timezone_offset_minutes")
        offset = int(offset) if offset is not None else None
        if offset is not None and not -1439 <= offset <= 1439:
            raise ValueError("timezone_offset_minutes must be between -1439 and 1439")
        start = date.fromisoformat(request.args["start"]) if "start" in request.args else None
        end = date.fromisoformat(request.args["end"]) if "end" in request.args else None
        if start and end and start > end:
            raise ValueError("start must be on or before end")
        report = analyze(data, offset, start, end, request.args.getlist("author_id"))
    except (BadRequest, json.JSONDecodeError, UnicodeDecodeError, RecursionError):
        return jsonify(error="Invalid JSON"), 400
    except (ValueError, TypeError, AttributeError, OverflowError):
        return jsonify(error="Invalid Telegram export or analysis parameters"), 400
    return jsonify(report)
