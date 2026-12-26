# 让自己的网站显示在 NotchShare

用户在灵动岛「网站状态」中添加只读监测源。可以手填端点并选择 MCP 或 JSON，也可以粘贴站长发给自己的连接配置。先预览，在本机选择显示哪些指标，再保存。各设备可以选择不同的指标。网站数据不会交给大模型。

## 先试一次

普通用户在软件内选择「试连本机示例」。示例用真实本机进程的内存和运行时间演示，有效期十分钟。退出程序会关闭示例。这个连接只在当前电脑有效。

开发者在仓库根目录运行 `node examples/monitor-provider/server.cjs --demo`（Node 22 或以上，无额外依赖）。终端会打印下面的连接配置，整段粘贴进软件即可。两种试用方式共用一个回环端口，同一时间只用一种。结束独立示例用 Ctrl+C。

```json
{"schema":"notchshare.connection.v1","transport":"mcp","endpoint":"http://127.0.0.1:47661/notchshare-demo/mcp"}
```

也可在「手动填写」选择 JSON，端点填 `http://127.0.0.1:47661/notchshare-demo/status.json`。示例不接收令牌。未运行示例时，这两个地址不能连接。

## 网站要提供什么

网站返回一份 UTF-8 JSON。固定数据格式见 [JSON Schema](../../ui/app/monitor-v1.schema.json)。网站维护者决定指标的稳定 ID、名称、值、单位、状态与异常原因。名称可翻译，ID 用于保留用户选择，发布后应保持不变。下面是历史示例，时间代表业务实际采样时间。

```json
{
  "schema":"notchshare.monitor.v1",
  "title":"我的招标平台",
  "observed_at":"2026-01-15T10:00:00Z",
  "ttl_seconds":180,
  "items":[
    {"id":"new_notices","label":"今日新增公告","value":37,"unit":"条","state":"ok"},
    {"id":"pending_files","label":"待处理附件","value":2,"unit":"份","state":"warning","detail":"两份附件等待人工复核"}
  ]
}
```

可返回 0 至 64 个项目。状态取 ok、warning、critical、unknown。界面直接按文本绘制。没有数据时省略值并使用 unknown。暂时失败的采集不应覆盖上次成功时间。读取缓存时不得把 observed_at 更新为请求时间。超过 ttl_seconds 显示过期。更换主版本需要明确适配。

多个采集系统频率差异很大时，可按系统分别发布连接，每个来源有自己的采样时间及有效期。一个快照需要合并不同时间的数据时，生产者应把已经失效的单项标为 unknown 并解释原因。超过 64 项时请拆分成多个有意义的来源，不要悄悄截断。

## 选择接入方式

| 网站现在有什么 | 要做的工作 |
| --- | --- |
| 已有 MCP 服务 | 在 Streamable HTTP 端点声明 resources 能力，在 resources/list 列出、在 resources/read 返回固定资源 `notchshare://monitor/v1/snapshot`。单项 contents 的 uri 与请求相同，mimeType 为 application/json，text 为上述 JSON 序列化结果。兼容本客户端的基线版本为 2025-11-25，可为此端点使用 JSON 响应。无需 tools、prompts 或大模型。 |
| 已有网站 API，想少加依赖 | 直接在只读 HTTPS 路由返回相同 JSON。也可定时原子替换静态 JSON 文件。无需部署 MCP 服务。 |
| 已有不同结构的监控 JSON | 参考 mapping.example.json，填写字段路径与状态对照。运行 `node examples/monitor-provider/map-json.cjs examples/monitor-provider/mapping.example.json examples/monitor-provider/upstream.example.json` 即可转换示例。现有系统把真实采样结果按相同方式写到快照文件即可。路径是 JSON Pointer，配置不能执行代码。 |
| 没有后台权限的第三方网页 | 让维护者提供只读监测接口，或使用公开可用性探测。首页可访问不能证明任务成功或附件完整。 |

网站可给所有用户分发不含秘密的相同配置，端点换成自己的地址。用户手填这两项也能连接。[连接配置的 JSON Schema](../../ui/app/monitor-connection-v1.schema.json) 和快照 Schema 分开版本化。

```json
{"schema":"notchshare.connection.v1","title":"我的招标平台","transport":"mcp","endpoint":"https://status.example.org/monitor/mcp"}
```

## 部署参考服务

已有后端可以直接实现上述格式。本目录还提供独立参考实现。用 `node examples/monitor-provider/server.cjs --snapshot /absolute/path/status.json` 启动，它仅监听服务器本机 127.0.0.1:47661。需要通过服务管理器预设 NOTCH_MONITOR_PUBLIC_ORIGIN（公网 HTTPS origin，不带路径与末尾斜杠）及 NOTCH_MONITOR_READ_TOKEN（至少 24 字符的独立随机只读令牌）。请用服务管理器的秘密配置，勿把令牌写入网址、命令行或仓库。

将 HTTPS 站点的 /monitor/ 反向代理到该进程，转发原 Host 与 Authorization，禁用共享缓存。保留 TLS 证书校验。GET /monitor/connection.json 是可分发的 MCP 连接配置。GET /monitor/schema.json 是快照 Schema。POST /monitor/mcp 读取 MCP 资源。GET /monitor/status.json 读取相同的 JSON。两个数据端点均需令牌。参考服务提供静态令牌，组织正式发布时应实现每用户或每设备只读凭证、轮换与撤销。不要复用管理员密码。

纯公开数据也可由自己的后端提供匿名只读 HTTPS。自定义来源首版仅支持具有公网地址的 HTTPS、匿名或预发只读令牌。需要 OAuth 交互、仅支持 stdio 的 MCP 和内网地址目前不在范围内。首次连接请核对域名和证书；连接描述文件不得携带凭据、命令或要执行的脚本。

## 给负责网站开发的同事

请为这个网站实现 NotchShare Monitor v1 只读数据源。请用真实业务结果生成快照，选择用户有权看到的指标，并按上述 Schema 提供稳定 ID、状态、采样时间、有效期及必要的异常原因。优先在现有 MCP 服务增加固定资源，或在现有 HTTPS 路由直接返回相同 JSON。把不含密钥的连接配置交给用户，私有数据另外发放只读凭证。请先交一份脱敏样例、正常与异常的对应结果以及预发布地址，确认后再动生产。客户端不需要 SSH、验证码、数据库权限或修复权限。
