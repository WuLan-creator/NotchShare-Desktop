# NotchShare 网站连接器示例

用 Python 3.10 或更新版本从仓库根目录启动。示例只依赖 Python 标准库。

```sh
python -B examples/site-connector-python/server.py
```

打开 [本地管理页](http://127.0.0.1:8765/)。可用 `--port 8766` 设置其他端口。管理页和 API 共用同一个 HTTP 服务，只监听 `127.0.0.1`。进程重启会清空设备、任务和处理记录。正式网站接入按 `notchshare.site.v2` 方案使用 HTTPS。

## 操作流程

1. 在管理页复制一次性配对码。配对码有效期为 10 分钟，生成新码会使旧码失效。要连接第二个设备，配对后再生成一个码即可。
2. 将演示采集页 A、B 设为故障或警告，再设回正常。客户端可通过快照看到状态变化。
3. 点击「发起访问申请」「发起短文本任务」或「生成练习图」。可从客户端提交，也可在管理页直接处理。管理页处理后，其他客户端拿旧任务提交会收到 `409`。点「刷新页面」可查看客户端处理的结果。
4. 练习图使用虚构的四位数字，只需人工查看并输入。填错或点击「换图」会产生新版本，有效期仍从任务创建时起算 2 分钟。请使用演示数据填写短文本。
5. 在「设备配对」里逐个吊销设备。已吊销的令牌立即失效。

## API

基础地址为 `http://127.0.0.1:8765/notchshare/v2/`。两个 POST 接口使用 `Content-Type: application/json`。`snapshot` 与 `action` 需要 `Authorization: Bearer <token>`。

| 请求 | 行为 |
| --- | --- |
| `POST enroll` | 提交 `{"code":"<一次性配对码>","scopes":["status","tasks"]}`，得到 `200` 和 `{"token":"…","scopes":["status","tasks"]}`。省略 `scopes` 或只选 `status` 即为只读。 |
| `GET snapshot` | 返回 `schema`、`site`、`observed_at`、`ttl_seconds`、`status`、`tasks` 和 `receipts`。只读设备的后两个数组为空。 |
| `POST action` | 提交 `task_id`、`revision`、`request_id`，再按任务提供 `option`、`answer` 或 `refresh: true` 中的一项。 |

`snapshot` 以 `ETag` 标识当前内容。把它原样提供给下一次轮询的 `If-None-Match`，内容相同时返回无正文的 `304`。即使状态不变，服务也会定期更新时间戳，以便客户端判断站点仍在线。

以下为 PowerShell 示例。先在管理页生成一个配对码，并创建一条访问申请。

```powershell
$base = 'http://127.0.0.1:8765/notchshare/v2/'
$pairing = @{code = (Read-Host '配对码'); scopes = @('status', 'tasks')} | ConvertTo-Json
$device = Invoke-RestMethod "${base}enroll" -Method Post -ContentType 'application/json' -Body $pairing
$headers = @{Authorization = "Bearer $($device.token)"}
$snapshot = Invoke-RestMethod "${base}snapshot" -Headers $headers
$snapshot.tasks | Format-Table id, revision, kind, title
$approval = $snapshot.tasks | Where-Object kind -eq 'approval' | Select-Object -First 1
$submission = @{
    task_id = $approval.id
    revision = $approval.revision
    request_id = [guid]::NewGuid().ToString()
    option = 'approve'
} | ConvertTo-Json
Invoke-RestMethod "${base}action" -Method Post -Headers $headers -ContentType 'application/json' -Body $submission
(Invoke-RestMethod "${base}snapshot" -Headers $headers).receipts
```

审批选项为 `approve` 和 `deny`。短文本任务提交 `answer`，长度上限见任务的 `input.max_length`。练习图内嵌于 `image.data`，格式由 `image.mime` 标明。

| 提交结果 | HTTP | 快照中的回执 `state` |
| --- | --- | --- |
| 同意、短文本收到、练习数字正确 | `202 {"accepted":true}` | `accepted` |
| 拒绝申请或练习数字错误 | `202 {"accepted":true}` | `rejected` |
| 请求换图 | `202 {"accepted":true}` | `refreshed` |
| 旧版本、已过期、任务不存在 | `410` | `expired` |
| 任务已处理 | `409` | `handled_elsewhere` |

`202` 表示请求已收到，客户端应在下一次快照按 `request_id` 读取结果。每条回执包含 `request_id`、`task_id`、提交时的 `revision` 和 `state`，只返回给发起请求的设备。练习图换新后，新的 `revision` 出现在 `tasks` 中。网络重试须沿用原请求 ID 和原操作，服务器返回第一次处理的结果。每次新操作应生成新的请求 ID。只读令牌提交会收到 `403`，无效或被吊销的令牌会收到 `401`。

管理页只用于本机演示。`server.py` 中的 `Demo.snapshot()`、`Demo.handle_action()` 和配对逻辑展示了接口所需的数据。示例未连接真实站点，未集成自动识别。

## 测试

```sh
python -B -m unittest discover -s examples/site-connector-python -v
```

测试通过进程内启动的回环 HTTP 服务覆盖配对、权限、吊销、ETag、状态变更、审批、短文本、换图、错误输入、过期、并发与重放。练习图测试使用事先声明的虚构数字。
