# DOFBOT 网页控制的任意位置积木分拣

该 ROS2 包把透视标定、YOLOv5 OM 推理、逆运动学、机械臂动作和电脑端 ArmVision 控制中心串联起来。

## 行为变化

- 主程序是长期在线服务，不再因为连续空帧自动退出。
- idle 模式继续识别和上传视频，但不会抓取。
- auto 模式连续抓取，直到网页切换为 idle 或 calibration。
- calibration 模式接受网页端的手动校准命令。
- voice 模式加载 WeNet OM 语音模型，可识别机械臂端 `sample.wav`，也可接收
  电脑网页麦克风录制的 PCM WAV；识别文字不会直接驱动机械臂。
- 每条网页控制命令都有唯一编号和执行确认。
- 抓取结果、目标列表、运行状态和视频均上传到电脑端。
- 一次分拣动作完成后不会立刻记为成功：机械臂先返回相机位并清空缓存，
  随后在短时窗口内复检原目标；只有原位置没有持续出现同类目标才记为成功。

## 构建

    cd /home/HwHiAiUser/RobotArm/ros2_dofbot_ws
    source setenv.sh
    colcon build --packages-select dofbot_garbage_yolov5 --symlink-install
    source install/setup.bash

## 启动

先启动逆运动学服务：

    source /home/HwHiAiUser/RobotArm/ros2_dofbot_ws/setenv.sh
    ros2 run dofbot_moveit dofbot_server

再启动分拣服务：

    source /home/HwHiAiUser/RobotArm/ros2_dofbot_ws/setenv.sh
    export ARM_WEB_SERVER=http://电脑局域网IP:3000
    export ROBOT_ID=dofbot-01
    export ROBOT_TOKEN='与电脑端一致的令牌'
    ros2 run dofbot_garbage_yolov5 garbage_sort

参数：

- --dry-run：执行识别和逆解但不驱动舵机。
- --display：在机械臂本地显示 OpenCV 画面。
- --standalone：诊断用的脱离网页自动模式，不建议正式运行使用。
- --stable-frames 3：目标连续稳定帧数。
- --cooldown-frames 15：一次抓取后的冷却帧数。
- --max-target-retries 2：单个空间目标最大尝试次数。
- --verify-frames 5：归位后最多使用多少个新识别帧复检上一次目标。
- --verify-window-s 1.2：复检的严格时间上限；超时后出现的同类目标不追溯到上一次抓取。
- --verify-required-matches 2：至少多少个复检帧命中才判定抓取失败。
- --verify-position-tolerance-px 30：与原目标中心的最大像素距离。
- --verify-flush-frames 5：机械臂归位后先丢弃的相机缓存帧数。
- --calibration PATH：指定持久校准 JSON。
- --wenet-model PATH：指定 `offline_encoder.om`。
- --wenet-vocab PATH：指定 `vocab.txt`。
- --voice-sample PATH：指定网页“识别 sample.wav”按钮使用的测试音频。

默认判定条件为：类别相同、中心距离不超过 30 像素，并且在归位后的
1.2 秒/前 5 个有效帧内至少命中 2 帧。复检期间不会开始下一次抓取；
若判定失败，该空间目标保留原尝试次数，并重新经过稳定帧门限后再尝试。

--empty-frames 仅为旧命令兼容保留，不再导致程序因工作区为空而退出。

## 网页校准顺序

1. 网页切换到校准模式，等待“期望模式”和“实际模式”都显示校准。
2. 点击“重新识别目标”。
3. 使用 X/Y/Z 和 J1–J5 按钮微调。
4. 依次测试“目标上方”“下降至抓取位”“闭合夹爪”“安全抬升”。
5. 点击“保存校准参数”。
6. 返回相机位，再切换到自动模式。

命令行 manual_calibrate 仍保留作为网页不可用时的维护工具。

## WeNet 语音识别

将课程提供的三个文件放到开发板目录：

    /home/HwHiAiUser/RobotArm/WeNet/offline_encoder.om
    /home/HwHiAiUser/RobotArm/WeNet/vocab.txt
    /home/HwHiAiUser/RobotArm/WeNet/sample.wav

激活 `ros-arm-env` 后确认其中已安装 `torch`、`torchaudio`、`ais_bench`。先用
独立命令验证模型、音频预处理和 CTC 解码：

    ros2 run dofbot_garbage_yolov5 voice_recognize

成功时会打印识别文字、有效 FBank 帧数和推理耗时。随后正常启动
`garbage_sort`，在网页进入“语音交互”模式，等待实际模式确认后点击
“识别 sample.wav”，也可以点击“开始麦克风录音”，说完后再次点击结束并识别。
浏览器将单声道 PCM WAV 上传到电脑服务器，机械臂使用一次性编号下载音频；命令
确认后服务器删除缓存，未处理的录音也会在 5 分钟后清理。

Chrome 只允许安全页面调用麦克风。在运行网页服务器的同一台电脑上请使用
`http://localhost:3000`；其他局域网设备需要为服务器配置 HTTPS，或在仅用于开发
测试的浏览器中将该局域网地址加入安全来源。当前阶段只完成语音到文字链路，指令
意图解析、二次确认和机械臂动作授权将在下一阶段接入。

## 安全说明

网页停止命令在当前抓取动作结束后处理，不能替代实体急停。首次真实运行只放一个积木，并准备随时断开机械臂电源。逆解结果、舵机范围和夹爪反馈仍会在动作层进行检查。
