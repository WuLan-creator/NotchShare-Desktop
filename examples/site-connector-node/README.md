# Node.js 审批接入示例

从仓库根目录运行 `node examples/site-connector-node/server.cjs`。终端显示本机 v2 地址和一次性配对码。使用支持本机模拟的 NotchShare 试用版，填入两项并授权处理事务，即可处理一条虚构的访问申请。示例数据在内存中，退出后清空。

实际接入时，快照读取你的网站状态和待办，提交调用自有的审批函数。正式网站使用 HTTPS，在服务端校验设备授权及审批业务权限，并原子处理版本和请求编号。若要运行完整的异常、恢复、审批及手工练习场景，请使用 [Python 模拟站](../site-connector-python/README.md)。
