# ArmVision 实机分拣与语音系统

本仓库中的实机系统由两部分组成：

- `arm_web_frontend/`：运行在本地电脑上的网页、Node.js服务和MySQL脚本。
- `ros2_dofbot_ws/`：运行在Atlas 200I DK A2上的ROS2、视觉推理、抓取、
  语音识别和网页通信程序。

浏览器只连接电脑。机械臂通过带令牌的HTTP接口主动连接电脑，因此无需把MySQL
暴露到局域网，也无需让浏览器直接访问机械臂。

## 电脑端初始化

安装Node.js 18+和MySQL 8，然后在PowerShell中执行：

```powershell
cd arm_web_frontend\server
Copy-Item .env.example .env
notepad .env
npm install
npm run init-db
npm start
```

必须在私有的`.env`中修改数据库密码、MySQL管理员密码、机械臂共享令牌和初始
管理员密码。不要提交`.env`。网页服务监听`0.0.0.0:3000`；防火墙只应在专用
网络开放TCP 3000，不要开放MySQL 3306。

## 机械臂端构建

```bash
cd /home/HwHiAiUser/RobotArm/ros2_dofbot_ws
source setenv.sh
colcon build --packages-select dofbot_garbage_yolov5 --symlink-install
source install/setup.bash
```

终端一启动逆运动学服务：

```bash
source /home/HwHiAiUser/RobotArm/ros2_dofbot_ws/setenv.sh
ros2 run dofbot_moveit dofbot_server
```

终端二启动长期在线的分拣服务：

```bash
source /home/HwHiAiUser/RobotArm/ros2_dofbot_ws/setenv.sh
export ARM_WEB_SERVER=http://电脑局域网IP:3000
export ROBOT_ID=dofbot-01
export ROBOT_TOKEN='与电脑端.env完全相同的令牌'
ros2 run dofbot_garbage_yolov5 garbage_sort
```

首次联调建议使用`--dry-run --display`，确认网页控制、视频与坐标正确后，再允许
真实运动。也可以将`robot_web.env.example`复制为私有的`robot_web.env`后加载。

## 运行模式

- `idle`：保持摄像头、推理、视频和识别结果上传，但不抓取。
- `auto`：持续识别并连续抓取，工作区为空时保持等待。
- `calibration`：停止自动抓取，接受偏移、关节、夹爪和保存命令。
- `voice`：加载WeNet模型，可识别样例音频或电脑网页麦克风录音。

模式切换采用“网页请求 → 数据库命令 → 机械臂领取 → 执行 → 回传确认”的闭环。

## 安全边界

网页停止命令会在当前阻塞式抓取动作结束后生效，不等同于实体急停。真实紧急情况
仍应使用机械臂电源或实体急停。语音识别结果当前只返回文字，不会直接生成舵机
动作。任何后续模型决策都必须先经过动作白名单、任务校验和本地安全控制层。
