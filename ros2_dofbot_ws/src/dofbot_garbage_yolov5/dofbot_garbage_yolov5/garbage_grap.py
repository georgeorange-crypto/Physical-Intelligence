"""Safe, blocking pick-and-place sequences for the DOFBOT arm."""

import math
import time


class MotionSafetyError(RuntimeError):
    """Raised when a requested joint vector is unsafe or malformed."""


class GarbageGrapMove:
    BIN_POSES = {
        "red": [45, 50, 20, 60, 265, 130],
        "blue": [27, 75, 0, 50, 265, 130],
        "green": [147, 75, 0, 50, 265, 130],
        "yellow": [133, 50, 20, 60, 265, 130],
    }
    JOINT_LIMITS = [(0, 180), (0, 180), (0, 180), (0, 180), (0, 270)]

    def __init__(self, arm=None, dry_run=False, calibration=None):
        self.calibration = calibration or {}
        self.dry_run = dry_run
        self.motion_time_scale = float(
            self.calibration.get("motion_time_scale", 1.0)
        )
        if not 0.25 <= self.motion_time_scale <= 2.0:
            raise MotionSafetyError(
                "motion_time_scale must be between 0.25 and 2.0"
            )
        gripper = self.calibration.get("gripper", {})
        self.open_angle = int(gripper.get("open_angle", 60))
        self.close_angle = int(gripper.get("close_angle", 135))
        self.gripper_move_ms = int(gripper.get("move_ms", 500))
        self.gripper_open_wait_s = float(gripper.get("open_wait_s", 1.0))
        self.gripper_close_wait_s = float(gripper.get("close_wait_s", 2.0))
        self.target_settle_s = float(gripper.get("target_settle_s", 1.2))
        self.close_confirm_min_angle = float(
            gripper.get("close_confirm_min_angle", 70)
        )
        self.close_attempts = max(1, int(gripper.get("close_attempts", 2)))
        self.current_pose = None
        if arm is None and not dry_run:
            import Arm_Lib

            arm = Arm_Lib.Arm_Device()
        self.arm = arm

    def _scaled_duration_ms(self, duration_ms):
        return max(100, int(round(float(duration_ms) * self.motion_time_scale)))

    def _scaled_wait_s(self, seconds):
        return max(0.05, float(seconds) * self.motion_time_scale)

    def _write6(self, joints, duration_ms):
        joints = list(joints)
        duration_ms = self._scaled_duration_ms(duration_ms)
        if self.dry_run:
            print(f"[dry-run] move6 {joints} in {duration_ms} ms")
        else:
            self.arm.Arm_serial_servo_write6_array(joints, duration_ms)
        self.current_pose = joints

    def _write(self, servo_id, angle, duration_ms):
        duration_ms = self._scaled_duration_ms(duration_ms)
        if self.dry_run:
            print(f"[dry-run] servo {servo_id} -> {angle} in {duration_ms} ms")
            return
        self.arm.Arm_serial_servo_write(servo_id, angle, duration_ms)

    def _wait(self, seconds):
        if not self.dry_run:
            time.sleep(self._scaled_wait_s(seconds))

    @classmethod
    def validate_ik_joints(cls, joints):
        if joints is None or len(joints) != 5:
            raise MotionSafetyError("IK must return exactly five arm joints")
        result = []
        for index, (value, limits) in enumerate(zip(joints, cls.JOINT_LIMITS), start=1):
            value = float(value)
            if not math.isfinite(value):
                raise MotionSafetyError(f"joint{index} is not finite")
            if not limits[0] <= value <= limits[1]:
                raise MotionSafetyError(
                    f"joint{index}={value:.2f} is outside [{limits[0]}, {limits[1]}]"
                )
            result.append(value)
        return result

    def move_to_camera_pose(self, camera_xy):
        raised = [camera_xy[0], camera_xy[1], 50, 50, 90, self.open_angle]
        camera = [camera_xy[0], camera_xy[1], 0, 0, 90, self.open_angle]
        self._write6(raised, 1000)
        self._wait(1.2)
        self._write6(camera, 1000)
        self._wait(1.2)

    def retract_safe(self):
        safe = list(self.calibration.get("safe_centre_pose", [90, 80, 50, 50, 265]))
        self._write6(safe + [self.open_angle], 1000)
        self._wait(1.0)

    def set_gripper(self, closed):
        action = "CLOSE" if closed else "OPEN"
        angle = self.close_angle if closed else self.open_angle
        wait_seconds = (
            self.gripper_close_wait_s if closed else self.gripper_open_wait_s
        )
        actual_wait_seconds = self._scaled_wait_s(wait_seconds)
        attempts = self.close_attempts if closed else 1
        last_angle = None

        for attempt in range(1, attempts + 1):
            print(
                f"[gripper] {action} attempt {attempt}/{attempts}: "
                f"servo6 -> {angle} degrees; waiting {actual_wait_seconds:.2f} s"
            )
            if not self.dry_run and hasattr(self.arm, "Arm_serial_set_torque"):
                self.arm.Arm_serial_set_torque(1)
                self._wait(0.1)

            # The group command has proved reliable for the arm joints. Keep
            # joints 1-5 at their last commanded values and change only joint 6.
            if self.current_pose is not None:
                self._write6(self.current_pose[:5] + [angle], self.gripper_move_ms)
            else:
                self._write(6, angle, self.gripper_move_ms)
            self._wait(wait_seconds)

            if self.dry_run:
                last_angle = angle
            else:
                last_angle = self.arm.Arm_serial_servo_read(6)
            print(f"[gripper] servo6 feedback: {last_angle}")

            if not closed or (
                last_angle is not None
                and float(last_angle) >= self.close_confirm_min_angle
            ):
                print(f"[gripper] {action} completed")
                return

            print(
                f"[gripper] close not confirmed: {last_angle} < "
                f"{self.close_confirm_min_angle}; retrying"
            )

        raise MotionSafetyError(
            "gripper failed to close: "
            f"servo6 feedback={last_angle}, required>={self.close_confirm_min_angle}"
        )

    def prepare_grasp_joints(self, name, joints):
        joints = self.validate_ik_joints(joints)
        global_offset = self.calibration.get(
            "grasp_joint_offset_deg", [0, 0, 0, 0, 0]
        )
        class_offsets = self.calibration.get("class_joint_offset_deg", {})
        class_offset = class_offsets.get(str(name).strip().lower(), [0, 0, 0, 0, 0])
        if len(global_offset) != 5 or len(class_offset) != 5:
            raise MotionSafetyError("joint offset arrays must contain five values")
        adjusted = [
            value + float(global_offset[index]) + float(class_offset[index])
            for index, value in enumerate(joints)
        ]
        return self.validate_ik_joints(adjusted)

    def move_above_grasp(self, joints):
        joints = self.validate_ik_joints(joints)
        safe = list(self.calibration.get("safe_centre_pose", [90, 80, 50, 50, 265]))
        above_target = [joints[0], 80, 50, 50, 265, self.open_angle]
        self._write6(safe + [self.open_angle], 1000)
        self._wait(1.0)
        self._write6(above_target, 800)
        self._wait(0.8)

    def move_to_grasp_preview(self, joints):
        joints = self.validate_ik_joints(joints)
        self.move_above_grasp(joints)
        self._write6(joints + [self.open_angle], 700)
        self._wait(0.8)

    def move(self, grasp_joints, bin_pose):
        safe_centre = list(
            self.calibration.get("safe_centre_pose", [90, 80, 50, 50, 265])
        ) + [self.open_angle]
        above_target = [grasp_joints[0], 80, 50, 50, 265, self.open_angle]
        above_bin = [bin_pose[0], 80, 50, 50, 265, self.close_angle]

        self._write6(safe_centre, 1000)
        self._wait(1.0)
        self.set_gripper(False)
        self._write6(above_target, 800)
        self._wait(0.8)
        self._write6(grasp_joints, 900)
        self._wait(self.target_settle_s)
        self.set_gripper(True)
        self._write6(above_target[:-1] + [self.close_angle], 1000)
        self._wait(1.0)
        self._write6(safe_centre[:-1] + [self.close_angle], 900)
        self._wait(0.9)
        self._write6(above_bin, 700)
        self._wait(0.7)
        self._write6(bin_pose, 900)
        self._wait(0.9)
        self.set_gripper(False)
        self._write6(above_bin[:-1] + [self.open_angle], 900)
        self._wait(0.9)
        self._write6(safe_centre, 900)
        self._wait(0.9)

    def arm_run(self, name, joints):
        key = str(name).strip().lower()
        bin_poses = self.calibration.get("bin_poses") or {
            name: pose[:5] for name, pose in self.BIN_POSES.items()
        }
        if key not in bin_poses:
            raise MotionSafetyError(f"Unsupported class: {name}")
        joints = self.prepare_grasp_joints(name, joints)
        grasp_pose = joints + [self.open_angle]
        bin_pose = self.validate_ik_joints(bin_poses[key]) + [self.close_angle]
        self.move(grasp_pose, bin_pose)
        return True


# Compatibility with the name used by the course material.
garbage_grap_move = GarbageGrapMove

