# 资产授权存档

## 写实马（主资产）
- 名称：Arabian Horse (rigged version), Grab3D
- 来源页：https://grab3d.com/models/animals/arabian-horse/
- 下载文件：https://grab3d.com/dl/arabian-horse-rigged/arabian-horse-rigged.glb
- 授权：CC0 1.0 Universal（public domain），个人与商用均可，无需署名
- 授权文本存档：`assets-src/LICENSE-grab3d.txt`（下载自 https://grab3d.com/dl/arabian-horse-rigged/LICENSE.txt）
- 下载日期：2026-12-22
- 规格：53 bones，动画 walk/run/idle/canter/jump；原始 300,000 三角面、2048px PBR 贴图
- AI 披露（来源方声明）：基础网格与贴图由 AI image-to-3D 工具（Meshy）生成，Blender 清理；骨骼/蒙皮/动画由 Meshy Auto-Rig 自动添加。若平台要求披露 AI 生成内容，此资产按 AI-assisted 计。
- 本地处理：Blender 4.2 Decimate 减面至 25,500 三角面，贴图缩至 1024px，导出 `assets/horse-real.glb`（2.2MB）

## 其他
- 赛道、骑师：沿用 v1 自制资产（Blender 程序化建模，`assets/track.glb`、`assets/horse-v1.glb` 仅取骑师部分）
- Three.js 0.170 + SkeletonUtils：MIT
- 草地/号码贴图：Canvas 程序生成
