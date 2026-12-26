# 添加内置模块

复制此目录，填写module.toml；以`modules/server-ops/src/lib.rs`的Module实现及`ui/Compact.tsx`、`Expanded.tsx`、`Settings.tsx`为完整可构建参照。先写设计三件套，在modules/index.toml登记模块及defaults默认开关，在modules/registry.rs注册Rust工厂，在modules/index.ts显式注册UI。增加ui/gallery状态证据及e2e回归。API v1不从用户目录加载代码。新模块的网络、设置及通知权限须在清单声明；动作由通用module_action分发，不为每个模块增加核心RPC。模板不加入产品注册表，不显示模拟内容。

先写状态机、双端体验和异常表。敏感内容不得进入manifest、设置、普通状态、诊断或日志。参照server-ops的清单、模块实现和意义回归。
