"""Server-rendered controls for the local demonstration site."""

from html import escape


STATUS_LABELS = {"ok": "正常", "warning": "警告", "error": "故障", "unknown": "未知"}


def render_admin(demo, site_name, api, titles, statuses):
    def form(operation, controls, target="", revision=""):
        return f'''<form method="post" action="/admin" class="controls">
          <input type="hidden" name="key" value="{demo.admin_key}">
          <input type="hidden" name="operation" value="{operation}">
          <input type="hidden" name="target" value="{target}">
          <input type="hidden" name="revision" value="{revision}">
          {controls}
        </form>'''

    if demo.code and demo.clock() < demo.code_expires:
        code = f'<code id="pairing-code" class="code">{demo.code}</code>'
    else:
        code = '<span id="pairing-code">配对码已使用或已过期</span>'
    renew = form("issue_code", '<button>生成新配对码</button>')

    devices = []
    for device in demo.devices.values():
        scopes = "查看状态与处理事务" if "tasks" in device.scopes else "只读状态"
        revoke = form("revoke", '<button class="secondary">吊销</button>', str(device.id))
        devices.append(f'<li><span>设备 {device.id} <small>{scopes}</small></span>{revoke}</li>')

    sources = []
    for source in demo.sources.values():
        state = source["state"]
        options = []
        for status in statuses:
            selected = " selected" if status == state else ""
            options.append(f'<option value="{status}"{selected}>{STATUS_LABELS[status]}</option>')
        control = form("status", f'''<select name="value" aria-label="{source['name']}状态">
          {''.join(options)}</select><button>更新</button>''', source["id"])
        detail = source.get("reason", STATUS_LABELS[state])
        sources.append(f'<li><span>{source["name"]} <small class="{state}">{detail}</small></span>{control}</li>')

    create_buttons = (
        ("approval", "发起访问申请"), ("text", "发起短文本任务"), ("captcha", "生成练习图"),
    )
    create = "".join(form("task", f"<button>{label}</button>", kind) for kind, label in create_buttons)
    pending = []
    for task in demo.tasks.values():
        if task.state != "pending":
            continue
        if task.kind == "approval":
            actions = form("approve", '<button>同意</button>', task.id, task.revision)
            actions += form("deny", '<button class="secondary">拒绝</button>', task.id, task.revision)
        elif task.kind == "captcha":
            controls = '''<input name="value" inputmode="numeric" autocomplete="off" maxlength="4"
              aria-label="练习图片中的数字" required><button>提交</button>'''
            actions = f'<img src="data:image/png;base64,{task.image["data"]}" alt="练习数字图" width="108" height="44">'
            actions += form("answer", controls, task.id, task.revision)
            actions += form("refresh", '<button class="secondary">换图</button>', task.id, task.revision)
        else:
            controls = '''<input name="value" maxlength="64" autocomplete="off" aria-label="演示交接备注"
              placeholder="输入演示备注" required><button>提交</button>'''
            actions = form("answer", controls, task.id, task.revision)
        pending.append(f'''<li class="task"><div>{titles[task.kind]} <small>版本 {task.revision} {task.body}</small></div>
          <div class="controls">{actions}</div></li>''')

    history = [f'<li><time datetime="{stamp}">{stamp[11:19]} UTC</time><span>{title} · {escape(message)}</span></li>'
               for stamp, title, message in demo.history]
    return f'''<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{site_name}</title>
  <style>
    :root {{ color-scheme: light; font: 16px/1.55 system-ui, sans-serif; color: #172d46; background: #edf2f7; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; }}
    main {{ max-width: 940px; margin: auto; padding: 36px 22px; }}
    header, li {{ display: flex; align-items: center; justify-content: space-between; gap: 12px; }}
    header {{ margin-bottom: 20px; }}
    header p, small, time {{ color: #435970; }}
    h1, h2, p {{ margin: 0; }}
    h1 {{ font-size: 1.7rem; }}
    h2 {{ font-size: 1.14rem; margin-bottom: 12px; }}
    section {{ background: white; border: 1px solid #cbd8e6; border-radius: 12px; padding: 18px; margin-bottom: 12px; }}
    a {{ color: #164d7c; white-space: nowrap; }}
    code {{ overflow-wrap: anywhere; }}
    .pair {{ margin: 8px 0 6px; }}
    .code {{ font-size: 1.25rem; letter-spacing: .05em; }}
    ul {{ list-style: none; padding: 0; margin: 10px 0 0; }}
    li {{ border-top: 1px solid #e2eaf2; padding: 9px 0; justify-content: space-between; }}
    .task {{ display: grid; }}
    .controls {{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0; }}
    button, select, input {{ font: inherit; border: 1px solid #8299b0; min-height: 38px; padding: 4px 10px; border-radius: 6px; }}
    button {{ background: #20486b; color: white; cursor: pointer; }}
    .secondary {{ background: white; color: #20486b; }}
    input {{ max-width: min(210px, 100%); }}
    img {{ display: block; border-radius: 6px; }}
    .ok {{ color: #1d6345; }}
    .error {{ color: #a5242d; }}
    .warning {{ color: #815013; }}
    time {{ white-space: nowrap; font-size: .82rem; }}
    #history li {{ justify-content: flex-start; overflow-wrap: anywhere; }}
    @media (max-width: 540px) {{ li, header {{ align-items: flex-start; flex-direction: column; }} }}
  </style>
</head>
<body>
  <main>
    <header><div><h1>{site_name}</h1><p>本地演示 · notchshare.site.v2</p></div><a href="/">刷新页面</a></header>
    <section aria-labelledby="pairing">
      <h2 id="pairing">设备配对</h2>
      <p>接口路径 <code>{api}</code></p>
      <p class="pair">一次性配对码 {code}</p>
      <p><small>新码有效期 10 分钟。</small></p>
      {renew}
      <ul>{''.join(devices) or '<li>暂无已配对设备</li>'}</ul>
    </section>
    <section aria-labelledby="status"><h2 id="status">网站状态</h2><ul>{''.join(sources)}</ul></section>
    <section aria-labelledby="tasks">
      <h2 id="tasks">模拟事务</h2>
      <div class="controls">{create}</div>
      <ul>{''.join(pending) or '<li>暂无待办</li>'}</ul>
    </section>
    <section aria-labelledby="activity" id="history">
      <h2 id="activity">近期处理结果</h2>
      <p>这里显示网站已经收到的审批和填写结果。</p>
      <form method="get" action="/#history"><button class="secondary">刷新结果</button></form>
      <ul>{''.join(history) or '<li>暂无记录</li>'}</ul>
    </section>
  </main>
</body>
</html>'''.encode("utf-8")
