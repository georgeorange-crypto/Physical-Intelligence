from setuptools import setup


package_name = "dofbot_garbage_yolov5"

setup(
    name=package_name,
    version="1.0.0",
    packages=[package_name],
    package_data={package_name: ["config/*", "model/*"]},
    scripts=[
        "scripts/garbage_sort",
        "scripts/manual_calibrate",
        "scripts/voice_recognize",
    ],
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml", "README.md"]),
    ],
    install_requires=["setuptools"],
    zip_safe=False,
    maintainer="robot-arm-team",
    maintainer_email="student@example.com",
    description="YOLOv5 OM inference and ROS 2 IK based arbitrary-position block sorting",
    license="Apache-2.0",
    tests_require=["pytest"],
    entry_points={"console_scripts": []},
)

