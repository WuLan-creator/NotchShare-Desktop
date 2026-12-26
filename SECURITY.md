# 安全与隐私

## 安装前核验

请从 [GitHub Releases](https://github.com/WuLan-creator/NotchShare-Desktop/releases) 取得对应版本的安装包、`SHA256SUMS` 和 `SHA256SUMS.sig`。Windows 首发程序未作 Authenticode 签名，macOS Intel 版使用 ad hoc 签名且未公证。GitHub 上提供的发行签名用于验证文件完整性，不代表操作系统已信任发布者。

尽量从独立的可信渠道核实 `tools/public/release-public.pem`。v108 公钥文件的 SHA-256 指纹为 `472ba90b712a5eb14c2ee3a5588c258280c498032a568651e0ec999ec4e8bd3e`。签名文件为原始二进制。将二者与校验文件放在同一目录，使用支持 Ed25519 的 OpenSSL 3 校验。

```sh
openssl pkeyutl -verify -pubin -inkey release-public.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig
```

再将安装包的 SHA-256 与文件中对应的整行比较。Windows 使用 `Get-FileHash .\NotchShare-Windows-x64-Setup.exe -Algorithm SHA256`。Mac 使用 `shasum -a 256 NotchShare-macOS-Intel.zip`。Linux 使用 `sha256sum notchshare-uos-amd64.deb`。出现不一致时停止安装。

## 权限和数据

- 普通配对由两端确认。Tailscale 自动配对须本人在两端主动启用，依赖当前账号的所有权和节点身份。使用独立的个人账号，保护好各端登录状态。
- 仅为本人受控设备启用远控、键鼠共享和剪贴板。免确认授权会允许对端在无需现场点击的情况下操作本机。离职、遗失设备和更换电脑时立即撤销对应授权，并在相应平台移除设备。
- 剪贴板同步可能包含个人信息和复制的凭据。过滤和历史保存期限无法识别所有敏感内容。处理机密资料前请暂停同步。资料保存在本机，系统密钥库不可用时部分功能会暂停。
- 公开网址检查会访问配置的目标网址。网站接入会向你选择的域名发送设备授权及主动提交的结果。网站的权限边界、审计、令牌吊销和多租户隔离由该网站负责。配对文件属于短期凭据。
- 网络连通性、更新、Tailscale 登录及可选第三方模型等功能会连接对应服务。不要将未经授权的业务材料交给外部模型或公开问题追踪系统。
- 仅允许明确识别的应用组件。无需关闭防火墙、关闭 Gatekeeper、绕过系统策略或公开远程桌面端口。系统阻止安装时应先核实软件来源，再联系可信管理员。

## 报告问题

请优先使用本仓库 Security 页面提供的私密漏洞报告入口。若入口不可用，请先用无敏感细节的 Issue 请求私下联系维护者。提供受影响的版本、平台、影响范围和已脱敏的复现步骤。不要公开可用凭据、用户名、真实站点、屏幕录像或私有日志。
