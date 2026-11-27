"""Persistent manual calibration settings for block sorting."""

from copy import deepcopy
import json
from pathlib import Path


DEFAULT_CALIBRATION = {
    "motion_time_scale": 0.8,
    "pixel_mapping": {
        "center_x_px": 320.0,
        "image_bottom_y_px": 480.0,
        "x_pixels_per_meter": 4000.0,
        "y_pixels_per_meter": 3000.0,
        "y_scale": 0.8,
        "y_origin_m": 0.19,
    },
    "offset_m": {"x": 0.0, "y": 0.0},
    "grasp_z_m": 0.0,
    "grasp_joint_offset_deg": [0.0, 0.0, 0.0, 0.0, 0.0],
    "class_joint_offset_deg": {},
    "gripper": {
        "open_angle": 60,
        "close_angle": 135,
        "move_ms": 500,
        "open_wait_s": 1.0,
        "close_wait_s": 2.0,
        "target_settle_s": 1.2,
        "close_confirm_min_angle": 70,
        "close_attempts": 2,
    },
    "safe_centre_pose": [90, 80, 50, 50, 265],
    "bin_poses": {},
}


def default_calibration_path():
    return Path(__file__).resolve().parent / "config" / "sorting_calibration.json"


def _merge(defaults, supplied):
    result = deepcopy(defaults)
    for key, value in supplied.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = _merge(result[key], value)
        else:
            result[key] = value
    return result


def load_calibration(path=None):
    path = Path(path) if path else default_calibration_path()
    if not path.exists():
        return deepcopy(DEFAULT_CALIBRATION)
    with path.open(encoding="utf-8") as config_file:
        supplied = json.load(config_file)
    return _merge(DEFAULT_CALIBRATION, supplied)


def save_calibration(calibration, path=None):
    path = Path(path) if path else default_calibration_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    with temporary.open("w", encoding="utf-8", newline="\n") as config_file:
        json.dump(calibration, config_file, ensure_ascii=False, indent=2)
        config_file.write("\n")
    temporary.replace(path)
    return path

