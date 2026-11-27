"""Long-running, web-controlled arbitrary-position colour block sorter."""

import argparse
import os
from pathlib import Path
import sys
import tempfile
import time
import uuid

import cv2
import rclpy
from rclpy.utilities import remove_ros_args

from .calibration import save_calibration
from .camera_utils import load_corners, perspective_transform, read_camera_xy
from .garbage_identify import GarbageIdentifier
from .grasp_verification import PostGraspVerifier, targets_match
from .robot_web import RobotWebClient


VALID_MODES = {"idle", "auto", "calibration", "voice"}


def default_wenet_dir():
    return Path(os.environ.get("WENET_DIR", "/home/HwHiAiUser/RobotArm/WeNet"))


def same_target(first, second, tolerance_px=25):
    return targets_match(first, second, tolerance_px)


def build_parser():
    parser = argparse.ArgumentParser(
        description="DOFBOT web-controlled arbitrary-position block sorter"
    )
    parser.add_argument("--camera", type=int, default=0)
    parser.add_argument("--display", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--stable-frames", type=int, default=3)
    parser.add_argument("--cooldown-frames", type=int, default=15)
    parser.add_argument("--max-target-retries", type=int, default=2)
    parser.add_argument(
        "--verify-frames",
        type=int,
        default=5,
        help="Maximum fresh frames used to verify the previous grasp",
    )
    parser.add_argument(
        "--verify-window-s",
        type=float,
        default=1.2,
        help="Maximum post-return verification time in seconds",
    )
    parser.add_argument(
        "--verify-required-matches",
        type=int,
        default=2,
        help="Nearby same-class frames required to mark the grasp failed",
    )
    parser.add_argument(
        "--verify-position-tolerance-px",
        type=float,
        default=30.0,
        help="Maximum centre distance from the previous target",
    )
    parser.add_argument(
        "--verify-flush-frames",
        type=int,
        default=5,
        help="Buffered camera frames discarded after returning to camera pose",
    )
    parser.add_argument(
        "--empty-frames",
        type=int,
        default=0,
        help="Deprecated compatibility option; an empty workspace no longer stops the process",
    )
    parser.add_argument("--calibration", type=Path)
    parser.add_argument(
        "--server-url",
        default=os.environ.get("ARM_WEB_SERVER", ""),
        help="PC server URL, for example http://192.168.1.20:3000",
    )
    parser.add_argument(
        "--robot-token",
        default=os.environ.get("ROBOT_TOKEN", ""),
        help="Robot shared token; prefer the ROBOT_TOKEN environment variable",
    )
    parser.add_argument(
        "--robot-id",
        default=os.environ.get("ROBOT_ID", "dofbot-01"),
    )
    parser.add_argument(
        "--standalone",
        action="store_true",
        help="Run auto mode without the web server (diagnostic fallback only)",
    )
    wenet_dir = default_wenet_dir()
    parser.add_argument(
        "--wenet-model",
        type=Path,
        default=Path(os.environ.get("WENET_MODEL", wenet_dir / "offline_encoder.om")),
        help="WeNet offline encoder OM used by voice mode",
    )
    parser.add_argument(
        "--wenet-vocab",
        type=Path,
        default=Path(os.environ.get("WENET_VOCAB", wenet_dir / "vocab.txt")),
        help="WeNet token vocabulary used by voice mode",
    )
    parser.add_argument(
        "--voice-sample",
        type=Path,
        default=Path(os.environ.get("WENET_SAMPLE", wenet_dir / "sample.wav")),
        help="Robot-local audio used by the first-stage voice recognition test",
    )
    return parser


def attempted_count(attempted_targets, target, tolerance_px=25):
    for previous, count in attempted_targets:
        if same_target(previous, target, tolerance_px):
            return count
    return 0


def record_attempt(attempted_targets, target, tolerance_px=25):
    for index, (previous, count) in enumerate(attempted_targets):
        if same_target(previous, target, tolerance_px):
            attempted_targets[index] = (target, count + 1)
            return count + 1
    attempted_targets.append((target, 1))
    return 1


def remove_disappeared_attempts(attempted_targets, detections, tolerance_px=25):
    if not detections:
        attempted_targets.clear()
        return
    attempted_targets[:] = [
        item
        for item in attempted_targets
        if any(
            same_target(item[0], current, tolerance_px)
            for current in detections
        )
    ]


def validate_runtime_options(options):
    if options.verify_frames < 1:
        raise ValueError("--verify-frames must be at least 1")
    if options.verify_window_s <= 0:
        raise ValueError("--verify-window-s must be positive")
    if not 1 <= options.verify_required_matches <= options.verify_frames:
        raise ValueError(
            "--verify-required-matches must be between 1 and --verify-frames"
        )
    if options.verify_position_tolerance_px <= 0:
        raise ValueError("--verify-position-tolerance-px must be positive")
    if options.verify_flush_frames < 0:
        raise ValueError("--verify-flush-frames cannot be negative")


def adjusted_joints(identifier, target):
    if target is None:
        raise RuntimeError("No calibration target. Send detect first.")
    base = identifier.request_ik(target.arm_xy)
    return identifier.motion.prepare_grasp_joints(target.name, base)


def run_calibration_action(action, identifier, target, detections, camera_xy):
    calibration = identifier.calibration
    if action == "detect":
        selected = identifier.select_target(detections)
        if selected is None:
            raise RuntimeError("No target detected")
        return selected

    if action in ("x+", "x-", "y+", "y-"):
        axis = action[0]
        calibration.setdefault("offset_m", {}).setdefault(axis, 0.0)
        calibration["offset_m"][axis] += 0.001 if action[1] == "+" else -0.001
        identifier.refresh_runtime_calibration()
        return target

    if action in ("z+", "z-"):
        calibration["grasp_z_m"] = float(calibration.get("grasp_z_m", 0.0))
        calibration["grasp_z_m"] += 0.001 if action[1] == "+" else -0.001
        return target

    if len(action) == 3 and action[0] == "j" and action[1] in "12345":
        index = int(action[1]) - 1
        offsets = calibration.setdefault(
            "grasp_joint_offset_deg", [0.0, 0.0, 0.0, 0.0, 0.0]
        )
        offsets[index] += 1.0 if action[2] == "+" else -1.0
        return target

    if action == "above":
        identifier.motion.move_above_grasp(adjusted_joints(identifier, target))
    elif action == "down":
        identifier.motion.move_to_grasp_preview(adjusted_joints(identifier, target))
    elif action == "open":
        identifier.motion.set_gripper(False)
    elif action == "close":
        identifier.motion.set_gripper(True)
    elif action == "up":
        identifier.motion.retract_safe()
    elif action == "home":
        identifier.motion.move_to_camera_pose(camera_xy)
    elif action == "save":
        save_calibration(calibration, identifier.calibration_path)
    else:
        raise ValueError("Unsupported calibration action: " + action)
    return target


def update_web_status(web, mode, runtime_state, identifier, error_message=None):
    if web is None:
        return
    web.update_status(
        actual_mode=mode,
        state=runtime_state,
        calibration=identifier.calibration,
        metrics={},
        error_message=error_message,
    )


def main(argv=None):
    raw_args = sys.argv if argv is None else argv
    options = build_parser().parse_args(remove_ros_args(args=raw_args)[1:])
    validate_runtime_options(options)
    if not options.standalone and (not options.server_url or not options.robot_token):
        raise RuntimeError(
            "Web-controlled mode requires ARM_WEB_SERVER and ROBOT_TOKEN. "
            "Use --standalone only for local diagnostics."
        )

    rclpy.init(args=raw_args)
    node = rclpy.create_node("dofbot_garbage_sorter")
    package_dir = Path(__file__).resolve().parent
    config_dir = package_dir / "config"
    camera_xy = read_camera_xy(config_dir / "XYT_config.txt")
    corners = load_corners(config_dir / "dp.bin")

    identifier = None
    capture = None
    web = None
    mode = "auto" if options.standalone else "idle"
    runtime_state = "starting"
    runtime_error = None
    pending = None
    calibration_target = None
    stable_count = 0
    cooldown = 0
    blocked_count = 0
    sorted_count = 0
    attempted_targets = []
    verification = None
    last_detection_upload = 0.0
    voice_asr = None

    try:
        identifier = GarbageIdentifier(
            node=node,
            dry_run=options.dry_run,
            calibration_path=options.calibration,
        )
        identifier.motion.move_to_camera_pose(camera_xy)

        if not options.standalone:
            web = RobotWebClient(
                options.server_url,
                options.robot_token,
                robot_id=options.robot_id,
            )
            web.start()

        capture = cv2.VideoCapture(options.camera)
        if not capture.isOpened():
            raise RuntimeError("Unable to open camera index {}".format(options.camera))

        runtime_state = "ready"
        update_web_status(web, mode, runtime_state, identifier)
        node.get_logger().info(
            "sorter service started in {} mode; empty workspace will keep waiting".format(
                mode
            )
        )

        while rclpy.ok():
            ok, frame = capture.read()
            if not ok or frame is None:
                runtime_state = "camera_error"
                runtime_error = "camera frame unavailable"
                update_web_status(web, mode, runtime_state, identifier, runtime_error)
                time.sleep(0.1)
                continue

            frame = cv2.resize(frame, (640, 480))
            rectified = perspective_transform(frame, corners)
            detections, annotated = identifier.infer(rectified)

            command = web.next_command() if web is not None else None
            while command is not None:
                command_id = command.get("command_id")
                command_type = command.get("type")
                payload = command.get("payload") or {}
                command_result = None
                try:
                    if command_type == "set_mode":
                        requested_mode = str(payload.get("mode", ""))
                        if requested_mode not in VALID_MODES:
                            raise ValueError("Unsupported mode: " + requested_mode)
                        if requested_mode == "voice" and voice_asr is None:
                            from .wenet_asr import WeNetASR

                            runtime_state = "loading_voice_model"
                            update_web_status(web, mode, runtime_state, identifier)
                            voice_asr = WeNetASR(
                                options.wenet_model,
                                options.wenet_vocab,
                            )
                            node.get_logger().info(
                                "WeNet voice model loaded from {}".format(
                                    options.wenet_model
                                )
                            )
                        mode = requested_mode
                        pending = None
                        stable_count = 0
                        cooldown = 0
                        if verification is not None and web is not None:
                            context = verification
                            web.publish_event(
                                context["event_id"],
                                context["target"].name,
                                context["target"].confidence,
                                context["target_arm"],
                                "skipped",
                                int((time.monotonic() - context["started"]) * 1000),
                                retry_count=context["attempt_number"] - 1,
                                error_code="E_VERIFY_INTERRUPTED",
                                error_message="mode changed during post-grasp verification",
                            )
                        verification = None
                        runtime_error = None
                        if mode == "calibration":
                            runtime_state = "calibrating"
                        elif mode == "voice":
                            calibration_target = None
                            identifier.motion.move_to_camera_pose(camera_xy)
                            runtime_state = "voice_ready"
                        else:
                            calibration_target = None
                            identifier.motion.move_to_camera_pose(camera_xy)
                            runtime_state = "ready"
                    elif command_type == "calibration":
                        if mode != "calibration":
                            raise RuntimeError("Robot is not in calibration mode")
                        runtime_state = "calibrating"
                        calibration_target = run_calibration_action(
                            str(payload.get("action", "")).lower(),
                            identifier,
                            calibration_target,
                            detections,
                            camera_xy,
                        )
                    elif command_type == "voice_recognize":
                        if mode != "voice":
                            raise RuntimeError("Robot is not in voice mode")
                        if voice_asr is None:
                            raise RuntimeError("WeNet voice model is not loaded")
                        runtime_state = "recognizing_voice"
                        update_web_status(web, mode, runtime_state, identifier)
                        audio_id = str(payload.get("audio_id", "")).strip()
                        if audio_id:
                            audio_bytes = web.download_voice_audio(audio_id)
                            temporary_path = None
                            try:
                                with tempfile.NamedTemporaryFile(
                                    suffix=".wav", delete=False
                                ) as temporary_audio:
                                    temporary_audio.write(audio_bytes)
                                    temporary_path = Path(temporary_audio.name)
                                command_result = voice_asr.transcribe(temporary_path)
                                command_result["audio"] = "browser_microphone.wav"
                            finally:
                                if temporary_path is not None:
                                    temporary_path.unlink(missing_ok=True)
                        else:
                            command_result = voice_asr.transcribe(options.voice_sample)
                        runtime_state = "voice_ready"
                        node.get_logger().info(
                            "voice recognition result: {}".format(
                                command_result.get("text") or "<empty>"
                            )
                        )
                    else:
                        raise ValueError("Unsupported command type: " + str(command_type))
                    web.acknowledge(
                        command_id,
                        True,
                        mode,
                        calibration=identifier.calibration,
                        result=command_result,
                    )
                    update_web_status(web, mode, runtime_state, identifier)
                except Exception as error:
                    runtime_state = "error"
                    runtime_error = str(error)
                    node.get_logger().error(
                        "command {} failed: {}".format(command_id, error)
                    )
                    web.acknowledge(
                        command_id,
                        False,
                        mode,
                        error_message=runtime_error,
                        calibration=identifier.calibration,
                    )
                    update_web_status(
                        web, mode, runtime_state, identifier, runtime_error
                    )
                command = web.next_command()

            now = time.monotonic()
            if web is not None and now - last_detection_upload >= 0.5:
                frame_id = "{}-{}".format(options.robot_id, time.time_ns())
                web.publish_detections(frame_id, detections)
                last_detection_upload = now

            if mode == "auto":
                if verification is not None:
                    context = verification
                    verifier = context["verifier"]
                    result = verifier.observe(detections, now)
                    runtime_state = "verifying"
                    pending = None
                    stable_count = 0
                    cv2.putText(
                        annotated,
                        "verify={} frame={}/{} match={}/{}".format(
                            context["target"].name,
                            verifier.frames_seen,
                            verifier.max_frames,
                            verifier.matching_frames,
                            verifier.required_matches,
                        ),
                        (15, 30),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.58,
                        (0, 165, 255),
                        2,
                    )

                    if result is not None:
                        target = context["target"]
                        duration_ms = int(
                            (time.monotonic() - context["started"]) * 1000
                        )
                        if result.status == "failed":
                            runtime_error = (
                                "post-grasp check failed: {} matching frame(s) "
                                "within {} px".format(
                                    result.matching_frames,
                                    verifier.tolerance_px,
                                )
                            )
                            node.get_logger().warning(runtime_error)
                            if web is not None:
                                web.publish_event(
                                    context["event_id"],
                                    target.name,
                                    target.confidence,
                                    context["target_arm"],
                                    "failed",
                                    duration_ms,
                                    retry_count=context["attempt_number"] - 1,
                                    error_code="E_GRASP_VERIFY_FAILED",
                                    error_message=runtime_error,
                                )
                            # Keep the previous attempt count and let the normal
                            # stable-frame gate schedule a controlled retry.
                            cooldown = 0
                        else:
                            runtime_error = None
                            sorted_count += 1
                            if web is not None:
                                web.publish_event(
                                    context["event_id"],
                                    target.name,
                                    target.confidence,
                                    context["target_arm"],
                                    "success",
                                    duration_ms,
                                    retry_count=context["attempt_number"] - 1,
                                )
                            cooldown = options.cooldown_frames
                        verification = None
                        runtime_state = "detecting"
                    # Never select a new target from a frame that belongs to the
                    # previous action's short verification window.
                    update_web_status(
                        web, mode, runtime_state, identifier, runtime_error
                    )
                    identifier.publish_image(annotated)
                    if web is not None:
                        encoded, jpeg = cv2.imencode(
                            ".jpg", annotated, [cv2.IMWRITE_JPEG_QUALITY, 75]
                        )
                        if encoded:
                            web.publish_frame(jpeg.tobytes())
                    if options.display:
                        cv2.imshow("DOFBOT sorting service", annotated)
                        if cv2.waitKey(1) & 0xFF in (ord("q"), 27):
                            break
                    rclpy.spin_once(node, timeout_sec=0.0)
                    continue

                remove_disappeared_attempts(
                    attempted_targets,
                    detections,
                    options.verify_position_tolerance_px,
                )
                eligible = [
                    item
                    for item in detections
                    if attempted_count(
                        attempted_targets,
                        item,
                        options.verify_position_tolerance_px,
                    )
                    < options.max_target_retries
                ]
                target = identifier.select_target(eligible)
                if detections and not eligible:
                    blocked_count += 1
                    runtime_state = "attention"
                    runtime_error = (
                        "Visible targets reached the retry limit; "
                        "move the block or enter calibration mode"
                    )
                else:
                    blocked_count = 0
                    runtime_error = None
                    if runtime_state != "grasping":
                        runtime_state = "detecting"

                if cooldown > 0:
                    cooldown -= 1
                    pending = None
                    stable_count = 0
                elif same_target(pending, target):
                    stable_count += 1
                else:
                    pending = target
                    stable_count = 1 if target is not None else 0

                if pending is not None:
                    cv2.putText(
                        annotated,
                        "target={} stable={}/{}".format(
                            pending.name, stable_count, options.stable_frames
                        ),
                        (15, 30),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.65,
                        (0, 0, 255),
                        2,
                    )

                if pending is not None and stable_count >= options.stable_frames:
                    attempt_number = record_attempt(
                        attempted_targets,
                        pending,
                        options.verify_position_tolerance_px,
                    )
                    event_id = str(uuid.uuid4())
                    started = time.monotonic()
                    runtime_state = "grasping"
                    update_web_status(web, mode, runtime_state, identifier)
                    sort_error = None
                    try:
                        identifier.sort_detection(pending)
                    except Exception as error:
                        sort_error = error
                        runtime_error = str(error)
                        node.get_logger().error("sorting rejected: {}".format(error))
                    try:
                        identifier.motion.move_to_camera_pose(camera_xy)
                        for _ in range(max(0, options.verify_flush_frames)):
                            capture.grab()
                    except Exception as error:
                        if sort_error is None:
                            sort_error = error
                            runtime_error = "camera pose restore failed: " + str(error)

                    target_arm = [
                        pending.arm_xy[0],
                        pending.arm_xy[1],
                        identifier.calibration.get("grasp_z_m", 0.0),
                    ]
                    if sort_error is not None:
                        if web is not None:
                            web.publish_event(
                                event_id,
                                pending.name,
                                pending.confidence,
                                target_arm,
                                "failed",
                                int((time.monotonic() - started) * 1000),
                                retry_count=attempt_number - 1,
                                error_code="E_SORT_FAILED",
                                error_message=runtime_error,
                            )
                        cooldown = options.cooldown_frames
                    else:
                        verification = {
                            "verifier": PostGraspVerifier(
                                pending,
                                time.monotonic(),
                                max_frames=options.verify_frames,
                                timeout_s=options.verify_window_s,
                                required_matches=options.verify_required_matches,
                                tolerance_px=options.verify_position_tolerance_px,
                            ),
                            "event_id": event_id,
                            "target": pending,
                            "target_arm": target_arm,
                            "started": started,
                            "attempt_number": attempt_number,
                        }
                        runtime_state = "verifying"
                    pending = None
                    stable_count = 0
                    if verification is None:
                        runtime_state = "detecting"

            elif mode == "calibration":
                runtime_state = "calibrating"
                pending = None
                stable_count = 0
            elif mode == "voice":
                runtime_state = "voice_ready"
                pending = None
                stable_count = 0
            else:
                runtime_state = "ready"
                pending = None
                stable_count = 0

            update_web_status(
                web, mode, runtime_state, identifier, runtime_error
            )
            identifier.publish_image(annotated)
            if web is not None:
                encoded, jpeg = cv2.imencode(
                    ".jpg", annotated, [cv2.IMWRITE_JPEG_QUALITY, 75]
                )
                if encoded:
                    web.publish_frame(jpeg.tobytes())

            if options.display:
                cv2.imshow("DOFBOT sorting service", annotated)
                if cv2.waitKey(1) & 0xFF in (ord("q"), 27):
                    break
            rclpy.spin_once(node, timeout_sec=0.0)

    except KeyboardInterrupt:
        pass
    finally:
        if web is not None and identifier is not None:
            update_web_status(web, "idle", "stopping", identifier)
            time.sleep(0.3)
            web.stop()
        if capture is not None:
            capture.release()
        cv2.destroyAllWindows()
        if identifier is not None:
            try:
                identifier.motion.move_to_camera_pose(camera_xy)
            except Exception as error:
                node.get_logger().warning(
                    "could not restore camera pose: {}".format(error)
                )
        node.get_logger().info(
            "sorter stopped after {} successful target(s)".format(sorted_count)
        )
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()
