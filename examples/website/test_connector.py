"""Integration checks use only synthetic data, a disposable database and loopback."""
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import threading
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from wsgiref.simple_server import make_server

from notchshare import Connector, Quiet, Refuse, SCOPES, dump


class Site(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir=Path(tmp.name)
        self.valid=True
        self.effects=[]
        def handle(con,actor,task,value,key):
            self.effects.append((actor,task['id'],value))
            return 'accepted'
        self.c=Connector(self.dir/'demo.sqlite3','QA',
                         authorize=lambda con,actor,task:self.valid and actor=='owner',handle=handle)

    def login(self, tasks=True):
        data=self.c.invite('https://example.org',tasks=tasks)
        grant=self.c.enroll({'code':data['code'],'scopes':SCOPES})
        self.assertEqual(grant['scopes'],SCOPES if tasks else ['status'])
        return 'Bearer '+grant['token']

    def test_atomic_code(self):
        code=self.c.invite('https://example.org')['code']
        def get(_):
            try:
                self.c.enroll({'code':code,'scopes':['status']})
                return True
            except Refuse:
                return False
        with ThreadPoolExecutor(4) as pool:self.assertEqual(sum(pool.map(get,range(4))),1)

    def test_debounce_and_expiry(self):
        auth=self.login()
        get=lambda:self.c.snapshot(auth)['status'][0]
        for i in range(1,15):
            self.c.observe('core','Core',i,'partial')
            self.assertEqual(get()['attention'],'detail')
        self.c.observe('core','Core',15,'failure')
        self.assertFalse(self.c.observe('core','Core',15,'failure'))
        self.assertEqual(get()['attention'],'detail')
        self.c.observe('core','Core',16,'failure')
        self.assertEqual(get()['attention'],'failure')
        self.c.observe('core','Core',17,'ok')
        self.assertEqual(get()['attention'],'detail')
        self.c.observe('core','Core',18,'ok')
        self.assertEqual(get()['attention'],'healthy')
        self.c.clock=lambda:9000000000
        with self.assertRaises(Refuse):self.c.snapshot(auth)

    def test_scope_idempotency_and_revoke(self):
        a,b,readonly=self.login(),self.login(),self.login(False)
        key=self.c.task('owner','Allow?',kind='approval')
        self.assertFalse(self.c.snapshot(readonly)['tasks'])
        data={'request_id':str(uuid.uuid4()),'task_id':key,'revision':1,'option':'deny'}
        def reject(auth,code,**changes):
            with self.assertRaises(Refuse) as err:self.c.submit(auth,{**data,**changes})
            self.assertEqual(err.exception.status,code)
        reject(readonly,403)
        reject(a,410,revision=0)
        reject(a,400,option='execute')
        self.c.submit(a,data)
        self.c.submit(a,data)
        reject(a,409,option='allow')
        reject(b,409)
        self.assertEqual(len(self.effects),1)
        self.assertEqual(self.c.snapshot(a)['receipts'][0]['request_id'],data['request_id'])
        self.assertEqual(self.c.snapshot(b)['receipts'],[])
        self.valid=False
        reject(a,403)
        with self.c.connect(False) as conn:device=self.c.device(conn,a)['id']
        self.c.revoke(device)
        with self.assertRaises(Refuse):self.c.snapshot(a)

    def test_client_end_to_end(self):
        self.c.observe('queue','Queue',1,'failure')
        self.c.observe('queue','Queue',2,'failure')
        self.c.task('owner','Approve?',kind='approval')
        self.c.task('owner','Message?',kind='text')
        code=self.c.invite('https://example.org',tasks=True)
        path=self.dir/'new.notchshare'
        path.write_text(dump(code),encoding='utf8')
        with make_server('127.0.0.1',0,self.c,handler_class=Quiet) as server:
            worker=threading.Thread(target=server.serve_forever,daemon=True)
            worker.start()
            try:
                subprocess.run(['node',str(Path(__file__).with_name('client-test.cjs')),str(path),str(server.server_port)],
                               timeout=20,check=True)
            finally:
                server.shutdown()
                worker.join()
        self.assertEqual(sorted(i[-1] for i in self.effects),['allow','sample'])


if __name__=='__main__':
    unittest.main()
