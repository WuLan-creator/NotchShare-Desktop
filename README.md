# NotchShare Desktop

**在一块键盘、几台电脑和你的在线服务之间，少切几次窗口。**

[English](README.en.md) · [下载](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest) · [设备连接](docs/connections.md) · [接入自己的网站](docs/website.md) · [本地构建](docs/build.md) · [报告问题](https://github.com/WuLan-creator/NotchShare-OSS/issues)

把电脑按真实位置摆好，鼠标可以从 Windows 穿过 UOS，移到 Mac。复制一张截图，在另一台电脑粘贴。网站上有需要人处理的事，顶部的灵动岛会展开，允许你看图、填写或确认。桌面客户端负责连接、权限和完整记录。

![同一个灵动岛的浅色与深色外观，包含可互动的山猫、待办、提醒、剪贴板和文件入口](docs/images/islands.png)

## 下载与安装

| 系统 | 安装包 | 怎么用 |
| --- | --- | --- |
| Windows x64 | [下载安装程序](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/NotchShare-Windows-x64-Setup.exe) | 安装到当前用户目录，从开始菜单打开。 |
| macOS Intel x64 | [下载应用 ZIP](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/NotchShare-macOS-Intel.zip) | 解压后将应用拖到「应用程序」。按实际使用的功能授予辅助功能、输入监控或屏幕录制权限。 |
| UOS / Debian amd64 | [下载 DEB](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/notchshare-uos-amd64.deb) | 使用系统安装器，或在下载目录执行 `sudo apt install ./notchshare-uos-amd64.deb`。桌面控制使用 X11。 |

[校验文件](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/SHA256SUMS) · [发行记录](CHANGELOG.md) · [安装限制和验证方法](SECURITY.md)

首发提供 x64 架构。Windows 安装器暂未使用 Authenticode 签名，Mac 包使用临时签名，尚未通过 Apple 公证。操作系统可能阻止安装。请先核对来源和文件摘要，保留系统安全保护。需要 ARM 原生版或受公司策略管理时，请先查看[构建说明](docs/build.md)。公开版使用独立资料目录。请避免同时运行不同发行通道的客户端。

### 第一次打开

从顶部的灵动岛或系统托盘打开桌面客户端。想显示待办、网站监控等页面，可在 **设置 → 页面管理** 中打开并调整顺序。只想试试网站提醒，可以先用[本机示例](docs/website.md)模拟故障、恢复和审批。

**已安装公开版 v108？** 保持自动更新开启，或在设置中检查更新。v109 沿用原签名公钥和资料目录，升级后从本仓库获取新版本。无需卸载，也无需重新配对。遇到网络问题时，可在上表下载同一平台的安装包覆盖安装。

## 三种连接方式

在两台电脑打开 **我的设备 → 配对设备**。已有设备时选择 **管理配对**。

| 适合的情况 | 选择 | 接下来的操作 |
| --- | --- | --- |
| 对方在另一处，想临时建立信任 | 配对码 | 一边生成邀请，另一边输入。双方核对设备身份并确认。 |
| 同一办公室或同一 Wi-Fi | 局域网 | 从附近的电脑中选中对方，再核对确认。 |
| 两台都是自己的电脑，常常异地使用 | Tailscale | 两端各启用一次。应用会检测安装状态、按需下载并打开官方登录。使用同一账号登录后，符合条件的设备自动互认，无需另输配对码。 |

Tailscale 是可选的独立系统服务。安装、网络扩展和账号登录可能需要你在操作系统或浏览器中确认。Windows 优先使用官网 MSI，另有完整安装包和 WinGet 软件源。Mac 和 UOS 也提供官网渠道。NotchShare 不接收你的 Tailscale 密码。

看到「已登录」后仍要检查设备是否在线、线路是否直连。跨网速度受两端的上传带宽、丢包和中继位置影响。[Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types) · [线路与权限排查](docs/connections.md)

## 日常功能

| 在哪里 | 能做什么 |
| --- | --- |
| 灵动岛 | 移动位置、顶边收起、悬停展开、切换深浅色或跟随系统。用四个页签快速记录待办、查看提醒、找回剪贴板和拖放文件。山猫的眼睛会跟随指针，停在两眼之间一秒会对眼、晕倒，再恢复。 |
| 我的设备 | 查看在线状态与线路，管理配对和撤销信任。按桌上实际位置拖动多个屏幕，分别启用键鼠共享与边缘穿屏。 |
| 文件传输 | 选择目标设备，发送文件或文件夹。查看接收请求、传输进度、近期记录和保存位置。 |
| 剪贴板 | 在已授权设备间同步文本和图片。灵动岛保留最近三天内的本地历史，受条数与容量上限约束。单击再复制，图片有缩略图，双击可放大。 |
| 远程控制 | 连接对方正在使用的主屏，或从支持的客户端通过 RDP 登录 Windows。可按设备授权、取消免确认控制。RDP 需要 Windows 登录凭据和支持远程桌面的系统版本，可能锁住本机屏幕。 |
| 待办 | 灵动岛直接输入，桌面查看清单与日历。设置时间、优先级、工作量，完成或稍后提醒。两处共用本机清单，近期与未来未完成事项优先。 |
| 网站监控 | 添加公开网址，或导入网站签发的连接文件。查看最新状态、持续故障、人工任务和处理结果。查看详情、标为已知悉、稍后提醒，或从岛上直接处理。 |
| SSH 服务器 | 配置主机、连接方式与认证信息，核对主机身份，按授权使用服务器功能。 |
| AI 对话 | 在设置中配置支持的模型服务和个人凭据，再使用对话页。第三方服务的费用与数据处理规则由相应服务提供方决定。 |
| 工具箱 | 计算器、世界时钟、网址收藏、壁纸、便笺、计时器及小工具。部分在线服务需要网络。 |
| 设置 | 管理启动与驻留、外观、灵动岛、通知、设备权限、网站、SSH、模型和更新。提供简体中文、繁体中文、英语和日语界面。 |

**设备配对与远程控制授权分开管理。** 出差前，请在被控电脑单独授权自己的设备，检查睡眠策略，并在有人能操作两端时先试连。Mac 需要系统权限，UOS 控制和 Windows RDP 另有依赖。[平台要求](docs/connections.md#远程控制)

## 让自己的网站发来可处理的提醒

- **只看在线状态**　在「设置 → 网站与 SSH → 网站来源」添加公开网址，无需部署程序。
- **看业务状态**　网站在已有 HTTPS 域名的 `/notchshare/v2/` 路径提供三个接口。站点管理员点击「连接 NotchShare」下载一次性 `.notchshare` 文件。打开文件或在客户端导入，核对网站、权限和预览后保存。
- **直接处理事务**　网站实现对应的业务授权和处理逻辑，用户在配对时另外允许互动。支持审批、短文本和手填验证码。只有网站发布了有效事务，才会显示输入框。只读连接不会收到事务正文。

网站通常仅需对外提供 **HTTPS TCP 443**。电脑主动向网站请求更新，无需配置公网入站端口。参考程序使用的 `127.0.0.1:8765` 仅供网站服务器本机使用。设备间连接与网站接口各自独立。

[网站接入教程与 Nginx 示例](docs/website.md) · [Python 参考连接器](examples/website/notchshare.py) · [本地互动模拟站](examples/site-connector-python/README.md)

### 哪些事情会打扰你

参考连接器按独立采集轮次判断。单次失败、进度未完成只留在详情。连续两轮确认失败才提醒，明确需要人处理时立即提醒。连续两次成功后结束故障。其他网站可根据自己的采集周期给出相应判断。

同一事件反复被读取不会增加失败次数。可以选择已知悉、延后一小时或明早九点。普通提醒展示一小时后退出灵动岛，持续故障保留在桌面详情。新故障、严重程度上升和新的人工任务可重新提醒。断网或快照失效时显示待确认。

## 更新、开发与反馈

公开版从本仓库的 GitHub Releases 检查更新，校验签名、目标平台和文件摘要后，等待空闲安装。无需填写 GitHub 访问令牌。网络受限时可直接下载上方安装包。自行分发请更换发行公钥和仓库地址。

- [从源码构建及本地测试](docs/build.md)
- [贡献指南](CONTRIBUTING.md) · [安全与隐私](SECURITY.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
- 提交问题请注明平台、架构、应用版本、连接方式和复现步骤。请移除验证码、邀请文件、账号、密钥、剪贴板内容和真实业务截图。

## 许可与致谢

完整桌面发行版遵循 [GPL-3.0-or-later 及附带署名条款](ui/eisland/LICENSE)。原 NotchShare 代码保留 [MIT 许可](LICENSE)。各第三方组件按各自的许可分发。项目独立维护，Tailscale 是可选集成。

Copyright (C) 2026-present JNTMTMTM<br>
Copyright (C) 2026-present pyisland.com<br>
Original author: JNTMTMTM[](https://github.com/JNTMTMTM)

[上游 eIsland 项目](https://github.com/JNTMTMTM/eIsland) · [版本和修改说明](THIRD_PARTY_NOTICES.md)
