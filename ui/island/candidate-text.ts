export const labels={
  hostServiceReady:'开机远控服务已运行',hostServiceStopped:'开机远控服务尚未运行',hostServiceMissing:'开机远控尚未启用；当前仍依赖登录后的程序。',hostServiceInstall:'开启开机远控',hostServiceEnable:'启动开机远控服务',hostServiceDisable:'关闭开机远控服务',hostBind:'绑定出差设备',hostRebind:'重新核对绑定',hostCompare:'核对开机远控身份',hostCode:'主机身份确认码',hostOfficeConfirm:'请核对两端六位码一致；对方确认后，用此电脑本机鼠标点击确认。绑定期间暂停跨屏键鼠。',hostControllerConfirm:'请与办公室 Windows 的六位码核对，一致后确认；还需在办公室本机完成确认。',hostWaitingOffice:'已确认，等待办公室本机确认',hostWaitingOther:'等待对方确认',hostSame:'一致，确认绑定',hostRemoteOnline:'远控主机在线',hostRemoteOffline:'远控主机暂时离线',
  remoteAwake:'已保持主机唤醒，锁屏后继续等待连接；显示器可关闭。',remoteOnBattery:'当前使用电池，未强制保持唤醒；请连接电源后用于出差远控。',remoteAwakeWaiting:'正在检查主机保持唤醒状态…',
  remote:'远程控制',remoteConnect:'远程控制',remoteUnsupportedTarget:'暂不支持这个方向的远程控制',remoteForget:'清除已存登录',remoteHostReady:'已启用 Windows 远程桌面。首次连接的设备需要本机确认。',remoteHostHint:'Windows 远程桌面（RDP）需要管理员确认。使用 RDP 连接会锁定 Windows 本机屏幕。',remoteHostEnable:'启用 Windows 远程桌面',remoteHostDisable:'关闭并恢复系统设置',remoteSetting:'正在等待系统确认…',remoteComponentMissing:'远控组件尚未安装完整，请更新软件。',remoteRequest:'请求控制此电脑',remoteScreenRequest:'请求查看主屏并控制键盘和鼠标',remoteScreenStop:'停止共享主屏',remoteBeingControlled:'已允许远控',remoteAllowOnce:'允许一次',remoteAllowAlways:'以后自动允许',remoteEndRevoke:'结束并撤销授权',remoteAuthorized:'已允许远控',remoteRevoke:'撤销远控授权',remoteWaiting:'等待对方确认',remoteActive:'远控窗口已打开',remoteReady:'正在准备登录',remoteEnd:'结束远控',remoteLoginHint:'请输入 Windows 账户密码（不是 PIN）。保存的密码留在这台电脑，只用于登录远控，不写入日志。',remoteUsername:'Windows 账户（如 域名\\用户名）',remotePassword:'Windows 账户密码',remoteSave:'保存到本机系统密钥库',remoteNoKeyStore:'系统密钥库不可用，本次可不保存密码连接。',remoteLogin:'打开远控窗口',remoteScope:'Windows 与 Mac 可在共享设置中允许主屏控制请求，每次连接都要在本机确认。UOS 共享当前 X11 桌面。使用 Windows 远程桌面（RDP）时仍需验证 Windows 账户。',
  openReceived:'打开接收位置',
  kvm:'键鼠共享',kvmEnable:'自动双向键鼠共享',kvmSend:'使用本机键鼠',kvmReceive:'允许对方控制本机',kvmSide:'对方屏幕位置',kvmRight:'对方屏幕在右边',kvmLeft:'对方屏幕在左边',kvmWaiting:'双向已就绪，触边即可跨屏',kvmActive:'正在使用本机键鼠跨屏',kvmStart:'开始控制',kvmLeave:'返回本机',kvmAutoReceive:'正在使用对方键鼠；操作本机即可接管',kvmHint:'默认自动开启。任一端触边即可跨屏，操作本机键鼠或触摸板立即接管。默认UOS在Windows右边；任一端调整位置会自动同步，调整时无需关闭共享。双击/长按Esc、Ctrl+Alt+Shift+Q 返回。',

  title:'NotchShare',candidate:'验收候选',expand:'展开 NotchShare',collapse:'收起',quit:'退出候选版',
  connecting:'正在连接本机服务…',devices:'设备',add:'添加设备',invite:'生成邀请',copy:'复制邀请',copied:'已复制',
  invitation:'对方设备的邀请',join:'连接并核对',pairHint:'本轮两机验收请先在 UOS 生成邀请，再复制到 Windows 输入。确认两边六位数字一致后，分别点击“一致”。邀请两分钟内有效。',
  code:'核对确认码',same:'一致',different:'不一致',waiting:'已确认，等待对方',
  noPeers:'尚未添加设备。添加并核对后即可互传文件。',online:'在线',offline:'离线',direct:'直连',relay:'中继',unknown:'路径确认中',
  revoke:'移除此设备',send:'发送文件',choose:'选择文件',drop:'将文件拖到这里，或点击选择',filesOnly:'支持文件和文件夹；最多 64 个入口、10,000 项。中断后校验并复用断点。',
  choosePeer:'选择接收设备',selection:'待发送',inbox:'打开收件夹',accept:'接收',decline:'拒绝',cancel:'取消',pause:'暂停',folder:'选择文件夹',items:'项',resumed:'已复用断点',pausedHint:'已保留断点，重新选择原文件或文件夹发送即可继续。',
  transfers:'传输记录',noTransfers:'还没有传输记录',received:'来自',sent:'发送给',diagnostic:'诊断',close:'关闭',
  issues:'待验证能力',blocked:'异地远控、重启后无人值守、Windows 控制 UOS、多屏及睡眠恢复仍需验收。',
  updates:'软件更新',checkUpdate:'检查更新',applyUpdate:'重启并应用',stagedUpdate:'新版已下载并校验，空闲时可重启应用。',
  githubUpdateToken:'GitHub 只读令牌',githubUpdateSaved:'GitHub 令牌已保存在此设备。',githubUpdateSave:'保存令牌',githubUpdateRemove:'移除令牌',
  startup:'登录后自动启动此候选版',startupHint:'默认关闭，使用独立启动项，不改变旧软件。',
  ephemeral:'系统密钥库不可用。本次设备身份不会保存，重启后需要重新配对。',failed:'操作未成功',open:'查看文件',
  shortcut:'Ctrl+Alt+Shift+N 打开 · Esc 收起',inviteReady:'邀请已生成',revokeHint:'移除后立即断开该设备的活动连接。',
  clipboardFailed:'无法自动复制，请选中邀请文字后复制。',
  clipboard:'剪贴板同步',clipboardEnable:'自动同步文本和图片',clipboardHint:'已配对设备连接后自动开启；跨网络仍保持共享。可在此暂停，疑似密码与敏感格式继续忽略。',clipboardSent:'已发送',clipboardReceived:'已接收',clipboardIgnored:'已忽略敏感内容',clipboardPeer:'同步设备',
};
export const states:Record<string,string>={preparing:'正在准备',offered:'等待接收',transferring:'传输中',verifying:'校验中',completed:'完成 · 已校验',failed:'失败',cancelled:'已取消',declined:'已拒绝',expired:'已过期',paused:'已暂停',retrying:'连接中断，正在重试'};
export const errors:Record<string,string>={
  server_ops_revoke_pending:'本机已断开服务器；服务器离线，尚未确认远端撤销。请在服务器恢复后由管理员移除此设备授权。',server_ops_attempt_limit:'此任务已达到验证次数限制，请人工检查。',server_ops_job_closed:'附件任务已结束，不能再提交旧验证码。',
  module_notification_failed:'系统通知未能显示，请直接点击岛处理验证请求。',
  server_ops_identity:'服务器身份校验未通过，请与管理员核对后重新配对。',server_ops_invitation:'服务器邀请码无效或已过期，请生成新邀请。',server_ops_pair_limit:'服务器配对请求过多，请完成已有确认后重试。',server_ops_pair_failed:'服务器配对未完成，请检查连接并重新核对。',server_ops_pair_rejected:'服务器配对已拒绝，请重新连接并核对。',server_ops_pair_missing:'服务器配对请求已结束，请重新生成邀请。',server_ops_pair_expired:'服务器配对确认已过期，请重新生成邀请。',server_ops_failed:'服务器协作操作未完成，请检查在线状态后重试。',
  module_start_failed:'模块启动或关闭失败，可重试模块开关；其他共享功能继续使用。',module_manifest:'模块清单校验失败，请更新应用。',server_ops_not_authorized:'服务器授权已失效，请重新配对。',server_ops_image_invalid:'验证码图片校验失败，请请求换图。',server_ops_image_limit:'验证码图片超过限制，请在服务器检查。',server_ops_queue_limit:'待处理请求已达上限，请先处理现有请求。',server_ops_missing:'验证请求已结束，请等待下一次更新。',server_ops_request_failed:'服务器未完成操作，请检查连接或重新接入。',
  module_unavailable:'模块服务暂不可用，其他共享功能可继续使用。',module_failed:'模块运行失败，可关闭后重新开启。',module_disabled:'模块已关闭，请先开启。',module_missing:'找不到此模块，请检查应用版本。',module_unknown:'此模块尚未注册。',module_api:'模块接口版本不兼容，请更新应用。',module_permission:'未取得此模块的授权，请核对服务器配对。',module_action:'模块不允许此操作。',module_invalid:'模块信息无效，请更新应用。',module_storage:'模块设置保存失败，请检查磁盘权限后重试。',module_config:'模块设置未能保存，请重试。',module_view_invalid:'模块返回的信息不完整，请稍后重试。',module_image_invalid:'验证码图片不可用，请请求换图。',module_shortcut_unavailable:'Ctrl+Alt+C 注册失败或已被占用，请点击岛处理请求。',
  server_ops_offline:'服务器离线，等待重新连接。',server_ops_expired:'请求已过期，请等待网站重新发起。',server_ops_revision:'图片已更新，旧输入已清空，请查看新图。',server_ops_handled:'请求已由其他客户端处理。',server_ops_image:'图片校验失败，请请求换图。',server_ops_limit:'请求或图片超过限制，请在服务器检查。',server_ops_storage:'服务器授权保存失败，请检查存储权限。',server_ops_pair:'服务器配对未完成，请重新核对邀请码。',server_ops_answer:'答案无效，请核对当前图片后重新输入。',server_ops_protocol:'服务器协议不兼容，请更新两端。',server_ops_unavailable:'服务器暂不可用，请检查连接。',server_ops_invalid:'请求无效或状态已变化，请等待更新。',
  host_binding_storage:'开机远控绑定记录不可用，请重新核对绑定；局域网共享仍可使用。',
  host_bundle_invalid:'开机远控组件校验未通过，请更新或重新安装软件。',host_install_failed:'开机远控服务设置未完成。请确认系统管理员提示后重试，原有共享仍可使用。',host_unavailable:'开机远控服务暂不可用，请在办公室电脑检查服务是否运行。',host_reply_invalid:'后台服务身份校验未通过，已阻止操作，请在办公室电脑检查服务。',host_identity_invalid:'主机身份信息不完整，已阻止绑定，请在办公室电脑重新准备。',host_local_required:'请使用办公室 Windows 的本机键盘鼠标确认绑定；远控和跨屏不能代替本机确认。',host_binding_invalid:'主机绑定核对未通过，请取消后重新核对两端确认码。',host_binding_expired:'主机绑定已过期，请在办公室电脑重新发起。',host_binding_waiting:'请先在出差设备核对确认码，再回办公室电脑确认。',host_busy:'主机已有待处理操作，请先完成或取消。',host_policy_failed:'主机授权未能保存，操作没有确认成功，请检查办公室电脑磁盘后重试。',host_request_invalid:'开机远控协议不兼容，请更新两端软件。',
  power_keepawake_failed:'未能确认主机防自动睡眠保护。请检查 Windows 电源设置中的睡眠和休眠为“从不”，并重新启动 NotchShare。',
  remote_declined:'对方拒绝了远控请求。',remote_local_required:'请在这台电脑的本机桌面确认授权。',
  remote_engine_unsupported:'这两台设备当前没有可用的共同远控方式。',
  remote_kvm_paused:'远控申请或会话期间暂停跨屏键鼠，文件和剪贴板继续共享。',remote_busy:'已有远控或系统设置正在进行，请先结束。',remote_expired:'远控请求已结束或过期，请重新发起。',remote_not_allowed:'远控未获授权或已被撤销。',remote_capture_denied:'未能共享主屏。请检查录屏权限，必要时重新打开 NotchShare。',remote_mac_access:'请在共享设置中允许 Mac 辅助功能、输入监控和屏幕录制，再点重新检查。',remote_settings_failed:'无法保存远程协助设置，请检查应用数据目录。',remote_host_unavailable:'对方电脑的远控服务未就绪。请确认对方软件已启动，并检查本机远控设置。',remote_engine_missing:'本机远控组件未就绪，请更新软件。',remote_setup_failed:'系统远控设置未成功或管理员确认已取消，请重试。',remote_firewall:'远控防火墙规则未能确认，已阻止通过软件建立远控，请重新设置。',remote_certificate:'远控证书校验未通过，请在 Windows 重新设置远控；不会忽略证书。',remote_login_failed:'Windows 账户或密码未通过验证。请清除已存登录后重新输入账户密码（不是 PIN）。',remote_engine_failed:'远控窗口未能连接，请确认对方在线后重试。',remote_credentials_invalid:'请输入有效的 Windows 账户与密码。',remote_credentials_locked:'无法读取已存登录，请解锁系统密钥库，或重新输入。',key_store_unavailable:'系统密钥库不可用，不能保存密码。请解锁密钥库或取消保存后连接。',
  kvm_mac_input:'请在「设备与共享」检查 Mac 的辅助功能和输入监控权限。',kvm_choose:'请选择要共享键鼠的电脑。',kvm_peer_pending:'请在另一台电脑上开启双方的键鼠共享。',
  kvm_input_unavailable:'未收到可用键鼠输入，已自动返回本机。请重新触边或打开诊断。',
  receive_choosing:'正在选择保存目录，请完成或取消对话框。',receive_directory:'所选目录不存在或不可写，请重新选择保存位置。',receive_open_failed:'文件已经保存，但未能打开文件夹，请点击“打开接收位置”重试。',
  kvm_locked:'桌面已锁定、屏保中或无法确认解锁状态，已停止键鼠控制。',kvm_network_quality:'当前键鼠路径 RTT 超过30ms或累计丢包达到1%，已暂停控制；网络恢复后自动重试。',kvm_legacy_owner:'旧版正在接管键鼠，请先关闭旧版 KVM，再开启这里。',kvm_legacy_unknown:'无法确认旧版 KVM 状态，请检查旧版配置。',kvm_native_failed:'原生键鼠适配器启动或运行失败，已释放键鼠。',kvm_wayland:'当前 Wayland 会话暂不支持键鼠共享。',kvm_platform:'当前平台暂不支持键鼠共享。',kvm_busy:'正在切换键鼠会话，请稍后重试。',kvm_limit:'输入队列或事件超出限制，已停止控制并释放按键。',kvm_session:'键鼠会话已失效，已释放按键，等待下一次触边。',kvm_superseded:'已由另一台设备接管，操作本机即可恢复。',kvm_paused:'正在等待对方自动连接，请确认两边新版在线。',kvm_timeout:'键鼠连接响应超时，已恢复本机控制。',kvm_connection_failed:'键鼠连接中断，已释放按键，等待自动恢复。',kvm_lan_required:'当前不是可用的局域网直连，键鼠已暂停；剪贴板继续共享。',

  peer_missing:'请先选择已配对设备。',clipboard_legacy_owner:'旧软件仍在同步剪贴板。请先在旧软件中关闭该功能，再开启候选版。',clipboard_legacy_unknown:'无法确认旧剪贴板设置，已保持暂停，请检查旧软件配置。',clipboard_wayland:'当前 Wayland 桌面不支持后台剪贴板同步。',clipboard_platform:'当前平台暂不支持剪贴板同步。',clipboard_paused:'对方尚未开启剪贴板同步，或同步已暂停。',clipboard_busy:'正在处理上一条剪贴板内容，请稍后重试。',clipboard_listener_failed:'系统剪贴板监听启动或运行失败，已停止同步。',clipboard_send_failed:'剪贴板未能发出，请检查对方在线并已开启同步。',clipboard_receive_failed:'剪贴板接收失败，当前本机内容已保留。',clipboard_limit:'剪贴板内容超过20MB，请改用文件传输。',clipboard_format:'剪贴板格式或编码不受支持，未修改本机内容。',
  startup_not_installed:'请使用安装目录中的候选版设置登录启动。',startup_conflict:'发现不同来源的同名启动项，已保留，请先检查。',startup_shortcut_failed:'系统快捷方式注册未成功，可继续从桌面启动。',
  peer_version_old:'对方版本不支持此功能，请先更新对方。普通文件仍可互传。',no_space:'接收端磁盘空间不足，已有断点已保留。',duplicate_path:'所选入口包含相同相对路径，请分开发送。',message_limit:'清单过大，请拆成较小批次发送。',file_write_failed:'接收文件写入失败，已保留已有断点，请检查磁盘和权限。',
  core_unavailable:'本机服务不可用，请重新启动候选版。',core_timeout:'本机服务响应超时，请稍后重试。',
  peer_declined:'对方拒绝了接收。',request_expired:'请求已过期，请重新发送。',cancelled:'传输已取消。',
  source_changed:'发送期间源文件发生变化，请重新选择后发送。',hash_mismatch:'文件校验失败，未保存不完整文件。',
  not_authorized:'设备未配对或权限已撤销，请重新添加设备。',invalid_name:'文件名暂不受支持，请更名后重试。',
  too_many_files:'每批最多选择 64 个入口、10,000 项，请分开发送。',empty_selection:'请先选择文件。',file_limit:'文件总大小超过候选版限制。',
  symlink_rejected:'所选内容包含链接或特殊文件，已拒绝。请先复制到普通目录再发送。',files_only:'请选择普通文件或文件夹，链接与特殊项目暂不支持。',
  pair_expired:'配对已过期，请生成新邀请。',pair_rejected:'配对未确认，请重新添加。',pair_locked:'配对入口已暂时锁定，请十分钟后重试。',
  invalid_invitation:'邀请无效或已过期，请在对方生成新邀请。',protocol_mismatch:'对端版本不兼容，请更新两边候选版。',
  selection_expired:'文件选择已过期，请重新选择。',connection_or_io_failed:'连接中断或文件读写失败。请检查对方在线、磁盘空间及权限后重新发送。',
  receive_filesystem_unsupported:'此保存位置不支持安全写入，请改选本机目录后重新接收。',name_conflict_limit:'保存目录中同名项目太多，请改选其他目录。',
  operation_failed:'操作未成功，请重试。',invalid_task_state:'请求已被处理，请刷新后查看记录。',task_missing:'任务已结束。',
  update_bad_signature:'更新签名不可信，已拒绝。现有版本继续运行。',update_wrong_target:'更新包不适用于本机平台或架构。',update_incompatible:'更新与当前运行时或通信协议不兼容。',update_hash_mismatch:'更新包校验失败，现有版本未改变。',update_download_failed:'更新源暂不可用或下载中断，稍后将重新检查。',update_prepare_failed:'更新准备失败，当前程序继续运行。',update_busy:'当前有传输或配对，请结束后再重启更新。',update_health_failed:'新版启动检查失败，已恢复旧版。',update_not_staged:'尚无已校验的新版本。',
  update_github_unauthorized:'GitHub 无法读取发布版本。请检查令牌权限或有效期。',update_github_key_store:'系统密钥库不可用，无法使用 GitHub 令牌。',update_github_invalid_token:'请使用 GitHub 细粒度令牌。',update_github_redirect:'附件地址不受信任，已停止下载。',
};
export const updateStates:Record<string,string>={current:'当前版本',development:'开发运行，未配置发布源',checking:'正在检查',downloading:'正在下载并校验',staged:'更新已准备',restarting:'正在交接',failed:'更新暂未成功',rolled_back:'已回退到旧版'};
export function errorText(code?:string){return code ? errors[code]||labels.failed : '';}
export const moduleLabels={
  verificationSource:'验证码来源',pairedSource:'已配对服务器',readOnlySource:'只读连接，未授权人工验证。',manualOffline:'人工验证通道离线，暂时无法接收验证码。',
  modules:'模块',enable:'启用模块',settings:'模块设置与服务器授权',permissions:'已声明权限',permissionServerOps:'服务器运行协作与人工验证',permissionUnknown:'其他模块权限',scope:'配对仅授权服务器运行协作；请在两端核对六位码后分别确认。',
  permissionNetwork:'已授权设备网络',permissionNotify:'系统通知',permissionHotkey:'全局快捷键',permissionSettings:'模块设置',
  serverOps:'服务器协作',urgent:'待人工验证',waiting:'正在读取模块状态…',noModules:'尚未注册内置模块。',noServers:'尚未接入服务器。请由服务器管理员生成两分钟有效的邀请码，在这里连接并核对。网站适配接入后，真实请求会自动出现在岛中。',
  moreRequests:'还有',moreRequestsHint:'项请求，处理后自动显示。',offlineRequest:'服务器离线或授权已撤销，连接恢复前无法提交或换图。',
  refreshWaiting:'正在等待新验证码',refreshRemaining:'获取等待剩余',inputRemaining:'输入剩余',
  refreshTimedOut:'获取新验证码超时',refreshTimedOutHint:'网站没有返回新验证码。可到网站的附件核验页查看任务状态。',
  noRequests:'当前没有待处理的人工验证请求。',invitation:'服务器邀请码',join:'连接服务器并核对',pairCode:'服务器配对确认码',pairHint:'请与服务器管理员核对六位数字，一致后双方分别确认。',same:'一致，授权此模块',different:'不一致，拒绝',servers:'已配对服务器',allowed:'已授权',revoked:'未授权',revoke:'撤销服务器授权',online:'在线',offline:'离线',
  autoAttempts:'Kimi 自动识别次数',manualOnly:'两次自动尝试已用完，请人工填写。',attachments:'附件获取状态',jobsUnknown:'服务器尚未上报附件获取状态',staleJob:'状态未更新，请等待服务器确认',getChallenge:'获取验证码',expiredHint:'验证码已过期。点击获取验证码后，服务器才会重新打开验证页面。',answer:'验证码答案',submit:'提交',refresh:'请求换图',later:'稍后处理',image:'验证码图片',enlarge:'放大图片',reduce:'恢复图片大小',imageFailed:'图片无法显示，请请求换图。',request:'验证请求',expires:'剩余',seconds:'秒',failures:'错误次数',focusHint:'点击输入框或按 Ctrl+Alt+C 输入，Enter 提交。',busy:'正在发送…',moduleCrashed:'模块界面出现错误，可关闭后重新开启模块。',retry:'重新读取模块',
};
export const moduleStates:Record<string,string>={registered:'已注册',starting:'正在启动',running:'运行中',disabled:'已关闭',failed:'运行失败'};
export const serverOpsStates:Record<string,string>={recognizing:'Kimi 正在识别',pending:'等待人工验证',shown:'等待输入',submitted:'已提交，等待网站验证',verifying:'网站正在验证',accepted:'验证通过',rejected:'验证未通过，请查看当前图片',refreshed:'已请求换图，等待网站更新',expired:'验证码已过期',cancelled:'请求已取消',handled_elsewhere:'已由其他客户端处理'};
export const captchaRefreshOutcomes:Record<string,{title:string;detail:string}>={
  verified:{title:'附件复核通过',detail:'网站已确认文件列表。可查看附件获取状态。'},
  confirmation_required:{title:'附件仍待复核',detail:'网站返回的附件状态仍需人工复核。请到网站的附件核验页查看。'},
  no_new_code:{title:'网站未提供新验证码',detail:'本次检查没有发现可输入的新验证码。请到网站的附件核验页查看。'},
  request_failed:{title:'获取新验证码失败',detail:'网站处理取码请求时遇到问题。可稍后手动重试。'},
  timed_out:{title:moduleLabels.refreshTimedOut,detail:moduleLabels.refreshTimedOutHint},
};

export const islandLabels={
  navigation:'功能页面',home:'概览',files:'传输',devices:'设备',server:'服务器',settings:'设置',
  ready:'协同已就绪',waitingConnection:'等待设备连接',connected:'台设备在线',yourDevices:'已配对设备',
  sendFile:'发文件',sharing:'键鼠共享',remote:'远程桌面',serverOps:'服务器协作',
  activeTransfers:'项传输进行中',needsAttention:'项请求待处理',noActivity:'跨设备协同，随手即用',
  sending:'发送',incoming:'收件',history:'记录',noIncoming:'没有待接收的文件',noHistory:'还没有传输记录',
  fileSubtitle:'选文件或直接拖入灵动岛',deviceSubtitle:'连接、共享与远程桌面',serverSubtitle:'任务提醒与人工验证',
  list:'连接',pairing:'添加',requests:'请求',connect:'接入',back:'返回',help:'操作说明',
  general:'常规',updates:'更新',modules:'模块',about:'关于',hostSettings:'Windows 远程桌面（RDP）',compatibility:'支持范围与说明',
  connectServer:'接入服务器',noServer:'尚未接入服务器',noServerHint:'连接服务器后，在这里接收任务与验证码提醒。',
  moduleDisabled:'服务器协作已关闭',enableModule:'开启服务器协作',manageModules:'管理模块',
  noDevices:'尚未连接设备',noDevicesHint:'添加另一台电脑，即可传文件和共享键鼠。',
  version:'版本',protected:'身份与已存登录保留在本机',currentDevice:'本机',on:'已开启',off:'已暂停',
  serverNotConnected:'等待服务器接入',sharingStatus:'键鼠与剪贴板',remoteStatus:'打开远控窗口',
};

export const widgetLabels={locale:'zh-CN',clock:'时钟与日历',today:'今天',tools:'小组件',disk:'磁盘',notes:'随手记',noteHint:'写点什么，自动保存到本机…',localOnly:'仅保存在本机，不上传',saving:'正在保存…',saved:'已保存',timer:'计时器',start:'开始',pause:'暂停',reset:'重置',done:'计时结束',minutes:'分钟',previousMonth:'上个月',nextMonth:'下个月',week:['一','二','三','四','五','六','日'],cpu:'CPU',memory:'内存',computer:'电脑',server:'服务器',online:'在线',offline:'离线',pending:'待验证',remote:'远控中',sharing:'跨屏中',transfer:'传输中',waiting:'待接收',requests:'待确认',remaining:'剩余',storageError:'本机保存失败，请重试',firstSample:'正在采样',direct:'直连',connected:'已连接'};

export const serverStatusLabels={status:'状态',cpu:'处理器',memory:'内存',disk:'存储',uptime:'持续运行',projects:'项目与服务',partitions:'磁盘分区',network:'网络流量',load:'系统负载',swap:'交换空间',sample:'采样',secondsAgo:'秒前',days:'天',hours:'小时',minutes:'分钟',used:'已用',available:'可用',total:'总容量',none:'未取得数据',oldAgent:'服务器代理需要更新，当前只支持验证码通道。',waiting:'正在等待服务器采样…',offline:'服务器离线，以下为最后一次采样',stale:'采样已过期，正在等待恢复',partial:'部分指标暂时不可用',unconfigured:'尚未配置项目健康检查',restarts:'次重启',noServers:'接入服务器后，在这里查看资源和项目运行状态。',sampling:'正在采样',running:'运行中',stopped:'已停止',failed:'异常',healthy:'正常',unhealthy:'检查失败',unknown:'状态未知',upload:'上传',download:'下载'};

export const attachmentStates:Record<string,string>={queued:'等待获取',running:'正常获取中',waiting_verification:'需要填写验证码',expired:'验证码已过期',completed:'附件获取完成',failed:'附件获取失败'};
