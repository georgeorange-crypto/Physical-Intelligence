"""Interactive manual calibration for XY offsets and grasp joint angles."""

import argparse
from pathlib import Path
import sys

import cv2
import rclpy
from rclpy.utilities import remove_ros_args

from .calibration import default_calibration_path, save_calibration
from .camera_utils import load_corners, perspective_transform, read_camera_xy
from .garbage_identify import GarbageIdentifier


HELP = """
Commands:
  detect             capture a new frame and select a target
  show               show current offsets and computed joint vector
  x+ / x-            adjust X by 1 mm
  y+ / y-            adjust Y by 1 mm
  z+ / z-            adjust grasp height by 1 mm
  j1+ ... j5+        add 1 degree to a global grasp joint offset
  j1- ... j5-        subtract 1 degree
  above              move to the safe point above the target
  down               descend to the calibrated grasp pose, gripper open
  open / close       open or close the gripper
  up                 retract to the safe centre pose
  home               return to the camera calibration pose
  save               save sorting_calibration.json
  help               show this help
  quit               retract, return home, and exit
"""


def build_parser():
    parser = argparse.ArgumentParser(description="Interactive DOFBOT grasp calibration")
    parser.add_argument("--camera", type=int, default=0)
    parser.add_argument("--display", action="store_true")
    parser.add_argument("--live", action="store_true", help="Allow real servo movement")
    parser.add_argument("--calibration", type=Path, help="Persistent sorting calibration JSON path")
    return parser


def capture_target(capture, identifier, corners, display):
    frame = None
    for _ in range(6):
        ok, frame = capture.read()
        if not ok:
            frame = None
    if frame is None:
        raise RuntimeError("camera frame unavailable")
    frame = cv2.resize(frame, (640, 480))
    rectified = perspective_transform(frame, corners)
    detections, annotated = identifier.infer(rectified)
    if display:
        cv2.imshow("manual calibration", annotated)
        cv2.waitKey(1)
    if not detections:
        print("No target detected.")
        return None
    for index, item in enumerate(detections):
        print(
            f"[{index}] {item.name} conf={item.confidence:.2f} "
            f"pixel={item.center_px} arm={item.arm_xy}"
        )
    choice = input("Target index [nearest]: ").strip()
    if choice:
        return detections[int(choice)]
    return identifier.select_target(detections)


def main(argv=None):
    raw_args = sys.argv if argv is None else argv
    options = build_parser().parse_args(remove_ros_args(args=raw_args)[1:])
    rclpy.init(args=raw_args)
    node = rclpy.create_node("dofbot_manual_calibration")
    identifier = None
    capture = None
    package_dir = Path(__file__).resolve().parent
    camera_xy = read_camera_xy(package_dir / "config" / "XYT_config.txt")
    corners = load_corners(package_dir / "config" / "dp.bin")
    calibration_path = options.calibration or default_calibration_path()
    target = None

    try:
        identifier = GarbageIdentifier(
            node=node,
            dry_run=not options.live,
            calibration_path=calibration_path,
        )
        identifier.motion.move_to_camera_pose(camera_xy)
        capture = cv2.VideoCapture(options.camera)
        if not capture.isOpened():
            raise RuntimeError(f"Unable to open camera index {options.camera}")
        print("LIVE movement enabled." if options.live else "DRY RUN: no servo movement.")
        print(HELP)

        while True:
            command = input("calibrate> ").strip().lower()
            if not command:
                continue
            if command == "detect":
                target = capture_target(capture, identifier, corners, options.display)
                continue
            if command == "help":
                print(HELP)
                continue
            if command == "quit":
                break
            if command == "save":
                path = save_calibration(identifier.calibration, calibration_path)
                print(f"Saved {path}")
                continue
            if command in ("x+", "x-", "y+", "y-"):
                axis = command[0]
                delta = 0.001 if command[1] == "+" else -0.001
                identifier.calibration["offset_m"][axis] += delta
                identifier.refresh_runtime_calibration()
                print(f"{axis}_offset={identifier.calibration['offset_m'][axis]:.4f} m")
                continue
            if command in ("z+", "z-"):
                delta = 0.001 if command[1] == "+" else -0.001
                identifier.calibration["grasp_z_m"] += delta
                print(f"grasp_z={identifier.calibration['grasp_z_m']:.4f} m")
                continue
            if len(command) == 3 and command[0] == "j" and command[1] in "12345" and command[2] in "+-":
                index = int(command[1]) - 1
                delta = 1.0 if command[2] == "+" else -1.0
                identifier.calibration["grasp_joint_offset_deg"][index] += delta
                print("joint offsets:", identifier.calibration["grasp_joint_offset_deg"])
                continue
            if command == "home":
                identifier.motion.move_to_camera_pose(camera_xy)
                continue
            if command == "up":
                identifier.motion.retract_safe()
                continue
            if command == "open":
                identifier.motion.set_gripper(False)
                continue
            if command == "close":
                identifier.motion.set_gripper(True)
                continue
            if command in ("show", "above", "down"):
                if target is None:
                    print("Run 'detect' first.")
                    continue
                base_joints = identifier.request_ik(target.arm_xy)
                adjusted = identifier.motion.prepare_grasp_joints(target.name, base_joints)
                print(
                    f"target={target.name} arm={target.arm_xy} "
                    f"base={base_joints} adjusted={adjusted}"
                )
                if command == "above":
                    identifier.motion.move_above_grasp(adjusted)
                elif command == "down":
                    identifier.motion.move_to_grasp_preview(adjusted)
                continue
            print("Unknown command. Type 'help'.")
    except KeyboardInterrupt:
        pass
    finally:
        if capture is not None:
            capture.release()
        cv2.destroyAllWindows()
        if identifier is not None:
            try:
                identifier.motion.retract_safe()
                identifier.motion.move_to_camera_pose(camera_xy)
            except Exception as error:
                node.get_logger().warning(f"could not restore arm: {error}")
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()

