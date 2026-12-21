# Mori Apple Clients (`personal-agent-apps`)

原生 Apple SwiftUI 客户端独立仓库（macOS + iOS + watchOS），通过 HTTP REST 与 WebSocket 连接独立后端仓库 `personal-agent`（默认 `http://127.0.0.1:3789` 或自托管中继地址）。

## 目录结构

```text
.
├── CompanionKit/                 # macOS & iOS 共享层：API/DTO、状态容器、Mori 设计系统、核心视图
├── MacApp/                       # macOS 原生应用入口（PersonalAgentMac）
├── CompanionApp/                 # iOS 应用入口与采集模块（PersonalAgentCompanion）
├── WatchApp/                     # watchOS 采集端（PersonalAgentWatch）
├── Shared/                       # iOS / watchOS 共享模型
├── project.yml                   # XcodeGen 工程声明
├── PersonalAgentCapture.xcodeproj/
├── Signing.xcconfig              # 共享签名默认配置（引用本地 gitignored LocalSigning.xcconfig）
├── LocalSigning.xcconfig.example # 本机签名配置模板
├── scripts/verify.sh             # 一键双端编译验证脚本
└── docs/                         # 前端设计规范与原型资产
    ├── MORI_DESIGN_SYSTEM.md
    ├── assets/
    └── prototypes/
```

## 快速开始

1. **配置本机签名**（首次）：
   ```bash
   cp LocalSigning.xcconfig.example LocalSigning.xcconfig
   # 填入自己的 DEVELOPMENT_TEAM 与 BUNDLE_ID_PREFIX（此文件已被 .gitignore 忽略）
   ```
2. **增删 Swift 文件后重生成 Xcode 工程**：
   ```bash
   xcodegen generate
   ```
3. **打开工程或命令行构建验证**：
   ```bash
   open PersonalAgentCapture.xcodeproj

   # 一键验证 macOS Release + iOS Simulator Debug
   ./scripts/verify.sh

   # 含 iOS Simulator Release 完整验证
   ./scripts/verify.sh --all
   ```

## 与后端仓库的契约对齐

- 后端仓库默认位于兄弟目录 `../personal-agent`（或通过环境变量 `MORI_BACKEND_DIR` 指定）。
- 在后端仓库运行 `cd ../personal-agent/assistant && bun run verify` 时，会自动探测本仓库并校验 `CompanionKit/Core/BackendModels.swift` 和 `CompanionKit/Core/AssistantAPI.swift` 与后端 `src/types.ts` 线协议字段及 WebSocket 事件一致性。
