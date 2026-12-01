"""
Local / Docker / ECS entry-point.
Run with:  uvicorn backend.local_api.main:app --reload
"""

from backend.app import create_app
from backend.local_api.parent_watchdog import start_parent_watchdog

# Under `--reload` this module is imported in a worker the reloader spawned;
# exit with the reloader instead of outliving it and holding its port (#11482).
start_parent_watchdog()

app = create_app()

# If you want to run in PyCharm and debug
if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=6468, reload=True, log_level="debug")
