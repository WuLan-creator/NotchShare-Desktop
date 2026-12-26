'use strict';
// Main-process user messages share one locale boundary, like the renderer.
module.exports={pairRequest:'收到配对请求，请核对两台电脑上的确认码',
  publicSites:{
    'zh-CN':{title:'NotchShare · 站点监测',failure:'连续三次收到异常响应。请在网站状态中查看。',unreachable:'从本机持续无法访问',mixed:'本机连续三次检测未取得正常结果',recovered:'该站点已从本机测得正常响应。'},
    'zh-TW':{title:'NotchShare · 網站監測',failure:'已連續三次收到異常回應。請查看網站狀態。',unreachable:'本機持續無法連線至網站',mixed:'本機連續三次檢測未取得正常結果',recovered:'本機已收到該網站的正常回應。'},
    ja:{title:'NotchShare · サイト監視',failure:'異常応答が3回続きました。サイトの状態を確認してください。',unreachable:'この端末から継続してアクセスできません',mixed:'この端末での確認で正常な結果が3回続けて得られませんでした',recovered:'この端末で再び正常応答を確認しました。'},
    en:{title:'NotchShare · Site monitoring',failure:'Three abnormal responses in a row. See website status for details.',unreachable:'Repeatedly unreachable from this device',mixed:'Three consecutive checks from this device failed to obtain a healthy result',recovered:'This device received a healthy response again.'},
  },
  siteAlertTitle:'网站运行异常',siteAlertBody:'打开「网站 → 网页运行状态」查看受影响的来源和原因。',
  siteManualTitle:'网站需要人工核验',siteManualBody:'请打开远程浏览器，验证登录状态或完成核验。',
  timerTitle:'NotchShare 计时器',timerComplete:'计时结束',
  receiveFolder:'选择接收文件的保存目录',
  receiveTitle:'收到文件请求',receiveSuffix:'请打开 NotchShare 接收或拒绝',completeTitle:'文件接收完成',completeSuffix:'个文件已校验并保存',
  selectTitle:'选择要发送的文件',tray:'NotchShare · 验收候选',open:'打开 NotchShare',inbox:'打开收件夹',quit:'退出候选版',
  selectFolder:'选择要发送的文件夹',
  startupTitle:'NotchShare 启动失败',startupFailed:'候选版未能启动。请查看候选目录的启动日志，现有软件仍可继续使用。',
  key_store_unavailable:'系统密钥库暂不可用，无法解密已有设备身份。请解锁系统密钥库后重试，原有配对不会被覆盖。',
};
