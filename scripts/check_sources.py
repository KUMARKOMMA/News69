"""Optional live source diagnostic; no credentials or response bodies are printed."""

import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import create_app


def main():
    app = create_app()

    def check(name):
        with app.test_client() as client:
            response = client.get("/api/" + name)
            payload = response.json
            if not payload or "status" not in payload:
                return name, response.status_code, {"status": "error"}
            return name, response.status_code, payload

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(check, ("quotes", "news", "events")))
    for name, code, payload in results:
        print(f"{name}: HTTP {code}, {payload['status']}")
        if name == "quotes":
            for quote in payload.get("quotes", []):
                print(f"  {quote['name']}: {quote['status']}")
        else:
            for source in payload.get("sources", []):
                print(f"  {source['name']}: {source['status']}")
    return 1 if any(code >= 500 for _, code, _ in results) else 0


if __name__ == "__main__":
    raise SystemExit(main())
