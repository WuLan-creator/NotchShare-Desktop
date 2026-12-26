# server-ops agent：人工验证码与只读遥测

这是NotchShare自有MIT服务器代理与本机协议库，不是网站代码改动。v26已加入S4a.2基础资源及白名单项目服务状态；阈值告警和S4a.3业务任务流水线继续单独实现。只有用户提供接入资料、确认实际网站文件级方案后，才修改或部署网站。

Linux上以专门的非root用户运行，状态目录0700、文件0600。编译产物为单个notch-server-agent，首次serve生成独立身份、api-token和admin-token；不读取网站账号/密码/Cookie，不开放TCP/HTTP公网端口，不执行对端传入的命令。iroh UDP/打洞/中继由库管理，不增加服务器防火墙规则。

先人工验证（示例路径按实际非root用户替换）：

```
notch-server-agent serve --data-dir /home/agent/.local/state/notchshare-server-agent
```

安装服务：将固定版本二进制及安装文件复制到服务器，核对正式发布哈希后，用非root账户执行`sh install.sh /absolute/path/notch-server-agent EXPECTED_SHA256`。安装的是systemd用户服务；若账号未启用linger，脚本明确提示退出SSH/重启后持续运行尚未验收，需要管理员配置。安装脚本不调用sudo、不修改网站或防火墙；不能把服务退出0当作正式无人值守验收。

在另一个服务器终端中执行：

```
notch-server-agent invite --data-dir /home/agent/.local/state/notchshare-server-agent
notch-server-agent pairs --data-dir /home/agent/.local/state/notchshare-server-agent
notch-server-agent confirm --data-dir /home/agent/.local/state/notchshare-server-agent --id PAIR_ID --accept
notch-server-agent devices --data-dir /home/agent/.local/state/notchshare-server-agent
notch-server-agent revoke --data-dir /home/agent/.local/state/notchshare-server-agent --id DEVICE_ID
```

邀请码粘贴到岛的服务器模块，双方显示同一六码后**用户分别确认**。设备仅获mod.server-ops权限，不进入桌面文件/KVM/RDP配对表；每台电脑分别配对。CLI需要管理token，网站只拿生产者api-token，不能借此新增设备。不要把邀请码/六码贴进日志。

## 本机接口

Unix Socket `<state>/agent.sock`，4字节大端帧长度+UTF-8 JSON；本机请求最大512KiB，回复及网络视图最大4MiB，每次连接一个请求。socket0600；网站适配需要相同账户或另行明确的最小访问方案，待实际部署账户确定后确认。凭据从本机0600文件读取，禁止在命令行、URL、日志中传token、图片或答案。

生产者接口包括 captcha.create、captcha.wait、captcha.result、captcha.refresh_result、captcha.cancel 和 status。取消也必须指定当前 revision，延迟的旧取消不能清除新图。`client.py`仅依赖 Python 标准库。

创建字段包括 id、revision（从 1 递增）、job_id、job_name、image_mime（PNG/JPEG）、image_base64、expires（Unix 秒）、window_id 和 opened_at。人工输入从实际开页起最多 120 秒。生产者可通过 status 协商 30、60 或 120 秒。最多 8 个同时待处理请求，单图不超过 256 KiB、尺寸不超过 4096 且像素不超过 4194304。图片只在内存，不允许外链图片。

网站保留原人工验证码会话。单次 wait 调用最多 30 秒，可持续轮询。event=answer 时用原验证函数处理，随后调用 result。手动 event=refresh 有独立的 120 秒命令期限。有新图时，用相同 id 和更大 revision 调用 create。没有新图时，用原 id、revision 和 command_until 调用 refresh_result，outcome 为 verified、confirmation_required、no_new_code 或 request_failed。代理只接受仍在有效期内的相同请求。各设备收到相同状态，首答生效。

status中的recovery_required用于agent重启后恢复：网站重新提交仍未过期的原请求/图，已过期任务自行停止。代理磁盘只保存恢复标识、过期时间和按任务计数的失败次数，不保存图或答案。3次错误暂停同一job_id，即使更换请求ID也不能继续自动重试。真实网站还未接入，不能据隔离协议测试宣称生产抓取已自动恢复。

撤销由服务器管理CLI立即生效，关闭该设备模块连接，其他设备不受影响。模块禁用仅停止本机模块，不关闭文件/RDP/键鼠或清除其偏好。

失败计数在同一job_id的所有请求之间单调累计，第三次同时取消该任务全部待验证请求。自动预算为整个任务两次，模型失败也扣次数；单次挑战通过不能清零。计数上限4096，未结束任务不因换图或重启被淘汰；容量不足明确拒绝，不静默清预算。completed/failed 任务墓碑保留7天，任务ID不得复用。过期卡片保留24小时，最多64张；只有用户刷新可开启新窗口。持久化失败不放行认领，图片和答案始终不落盘。

## v26 只读资源与项目服务

代理每10秒采集服务器整机CPU、负载、内存/交换、分区容量、网卡流量与运行时间，经现有已授权watch快照推送；不增加公网HTTP端口。老客户端可忽略新字段，新客户端对旧代理明确提示升级。失联/超过30秒无新样本标记过期，未知数值为null。

在实际`--data-dir`内配置`telemetry.json`（0600、运行用户可读）选择白名单项目，格式和边界见[遥测设计](../../docs/design/server-telemetry-v26.md)。只允许固定systemd服务只读检查或无认证/重定向的数字loopback HTTP健康检查；桌面不能传命令或写该配置。改配置需重启代理，保持原身份/授权目录。

管理CLI `notch-server-agent telemetry --data-dir /actual/state`只返回过滤后的遥测，`status`附带遥测但不影响生产者旧status结构。不要在命令行或日志传token。服务running只表示进程状态，不等同业务任务成功。云端本次实际升级、核对和旧版本位置记录在[交付报告](../../docs/reports/island-live-glass-v26-20261105.md)。
