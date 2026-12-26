"""Vercel Python function for live forecasts.

Routes (see vercel.json rewrites):
  POST /api/forecast/v2          -> full JSON response
  POST /api/forecast/v2/stream   -> server-sent events, one per simulated trial, then the response
It reuses dashboard/serve.py so hosted and local runs share one implementation. The model reads the
trimmed, arm-free inputs in model_inputs/ and caps simulated trials per run (MAX_DRAWS).
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("MODEL_DATA_DIR", str(ROOT / "model_inputs"))
os.environ.setdefault("MAX_DRAWS", "500")
sys.path.insert(0, str(ROOT / "dashboard"))
sys.path.insert(0, str(ROOT / "src"))

from serve import Handler  # noqa: E402


class handler(Handler):
    def do_POST(self):
        # Requests may arrive with the original path or the rewritten one (/api/forecast?stream=1).
        self.path = "/api/forecast/v2/stream" if "stream" in self.path else "/api/forecast/v2"
        super().do_POST()

    def do_GET(self):
        self.send_error(405)
