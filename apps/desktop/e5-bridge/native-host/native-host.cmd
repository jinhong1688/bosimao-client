@echo off
rem 波斯猫 E5 Chrome 桥接 native host 启动包装（Windows）
rem Chrome native messaging 需要可执行文件路径，.cmd 经 cmd.exe 启动 node
node "%~dp0index.js" %*
