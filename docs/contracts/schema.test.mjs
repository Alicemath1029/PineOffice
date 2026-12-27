// 执行方式：node --test docs/contracts/schema.test.mjs
// 只使用内存库、虚构数据和模拟产物标识，不读取实际仓库或运行任何模型。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  db.exec(`
    INSERT INTO workspaces (id,name) VALUES ('p','样例'),('x','其它');
    INSERT INTO workspace_roots (id,workspace_id,root_path,is_primary,access_mode)
      VALUES ('web','p','/example',1,'write'),('docs','p','/manual',0,'read'),
             ('srv','p','/backend',0,'write'),('other-root','x','/other',1,'write');
    INSERT INTO employees VALUES ('dev','p','01','小屿','前端'),('qa','p','02','阿青','测试'),
      ('other','x','01','另一位','开发');
    INSERT INTO tasks (id,workspace_id,title,status,version)
      VALUES ('t','p','修复标题换行','in_review',3),('u','p','另一任务','draft',0);
    UPDATE tasks SET acceptance_json='["desktop","mobile"]' WHERE id='t';
    INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt,status,root_id)
      VALUES ('dev1','p','t','dev','implementation',1,'completed','web');
    INSERT INTO revisions (id,task_id,source_run_id,base_commit,tree_hash,patch_ref)
      VALUES ('r1','t','dev1','base','tree1','patch1');
    UPDATE tasks SET current_revision_id='r1' WHERE id='t';
    INSERT INTO artifacts VALUES ('patch1','r1',NULL,'patch','r1/changes.patch','sample');
  `);
  return db;
}

function suite(db, attempt, revision='r1', mobile='passed') {
  const id = 'qa' + attempt;
  db.prepare(`INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt,status,revision_id)
              VALUES (?,'p','t','qa','verification',?,'completed',?)`).run(id, attempt, revision);
  for (const name of ['desktop','mobile']) {
    db.prepare('INSERT INTO checks (revision_id,run_id,case_id,status) VALUES (?,?,?,?)')
      .run(revision,id,name,name==='mobile' ? mobile : 'passed');
    db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?,?)')
      .run(id+'-'+name,revision,id,'screenshot.'+name,id+'/'+name+'.png','sample');
  }
}

// 事务示例。生产环境还要在授权后检查产物文件与摘要，验证清单由服务端决定。
// 该事务只接受候选成果，不会合并分支、启动子进程或替用户执行其他动作。
function accept(db, { commandId='cmd1', workspaceId='p', taskId='t', revisionId='r1', expectedVersion=3 }={}) {
  const digest = createHash('sha256').update(JSON.stringify([taskId,revisionId,expectedVersion])).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = db.prepare('SELECT * FROM commands WHERE command_id=?').get(commandId);
    if (prior) {
      if (prior.name!=='accept' || prior.workspace_id!==workspaceId || prior.request_digest!==digest)
        throw Error('idempotency conflict');
      db.exec('COMMIT');
      return JSON.parse(prior.result_json);
    }
    const latest = db.prepare(`SELECT id,status FROM runs WHERE workspace_id=? AND task_id=? AND revision_id=? AND kind='verification'
                               ORDER BY attempt DESC LIMIT 1`).get(workspaceId,taskId,revisionId);
    if (latest?.status!=='completed') throw Error('verification incomplete');
    const patch = db.prepare(`SELECT a.id FROM revisions r JOIN artifacts a
      ON a.id=r.patch_ref AND a.revision_id=r.id WHERE r.id=? AND a.kind='patch'`).get(revisionId);
    if (!patch) throw Error('missing patch');
    for (const name of ['desktop','mobile']) {
      const evidence = db.prepare(`SELECT 1 FROM checks c JOIN artifacts a
        ON a.run_id=c.run_id AND a.revision_id=c.revision_id
        WHERE c.run_id=? AND c.case_id=? AND c.status='passed' AND a.kind=?`)
        .get(latest.id,name,'screenshot.'+name);
      if (!evidence) throw Error('missing or failed case: '+name);
    }
    const row = db.prepare(`UPDATE tasks SET status='accepted', accepted_by='local-owner', version=version+1
      WHERE workspace_id=? AND id=? AND version=? AND current_revision_id=? AND status='in_review'
      RETURNING version`).get(workspaceId,taskId,expectedVersion,revisionId);
    if (!row) throw Error('stale command');
    const event = db.prepare(`INSERT INTO events (type,workspace_id,task_id,run_id,version,payload_json)
      VALUES ('task.accepted',?,?,?,?,?) RETURNING seq`)
      .get(workspaceId,taskId,latest.id,row.version,JSON.stringify({ revisionId }));
    const result = { version:row.version, seq:event.seq };
    db.prepare(`INSERT INTO commands (command_id,workspace_id,name,request_digest,result_json)
      VALUES (?,?,'accept',?,?)`).run(commandId,workspaceId,digest,JSON.stringify(result));
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

test('验收及事件原子写入，重放不产生新记录，异参冲突', t => {
  const db=fixture(t);
  suite(db,1);
  const result=accept(db);
  assert.deepEqual(result,{version:4,seq:1});
  assert.deepEqual(accept(db),result);
  assert.throws(()=>accept(db,{expectedVersion:4}),/idempotency conflict/);
  assert.throws(()=>accept(db,{commandId:'cmd2',expectedVersion:4}),/stale command/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM events').get().n,1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('最新验证轮须通过两项检查，并包含各自截图及对应版本的补丁', t => {
  const db=fixture(t);
  suite(db,1);
  suite(db,2,'r1','failed');
  assert.throws(()=>accept(db),/failed case/);
  suite(db,3);
  db.exec("DELETE FROM artifacts WHERE id='qa3-mobile'");
  assert.throws(()=>accept(db),/failed case/);
  suite(db,4);
  db.exec("DELETE FROM artifacts WHERE id='patch1'");
  assert.throws(()=>accept(db),/missing patch/);
  assert.equal(db.prepare("SELECT version FROM tasks WHERE id='t'").get().version,3);
});

test('基线可复现问题，但没有交付补丁不能验收', t => {
  const db=fixture(t);
  db.exec(`INSERT INTO revisions (id,task_id,base_commit,tree_hash)
    VALUES ('baseline','t','base','tree0');
    UPDATE tasks SET current_revision_id='baseline' WHERE id='t';`);
  suite(db,1,'baseline','failed');
  assert.throws(()=>accept(db,{revisionId:'baseline'}),/missing patch/);
});

test('旧版本或旧 version 不能验收新成果，验证证据不可跨版本拼接', t => {
  const db=fixture(t);
  suite(db,1);
  db.exec(`INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt,status,root_id)
      VALUES ('dev2','p','t','dev','implementation',2,'completed','web');
    INSERT INTO revisions (id,task_id,source_run_id,base_commit,tree_hash,patch_ref)
      VALUES ('r2','t','dev2','base','tree2','patch2');
    INSERT INTO artifacts VALUES ('patch2','r2',NULL,'patch','r2/changes.patch','sample');
    UPDATE tasks SET current_revision_id='r2',version=4 WHERE id='t';`);
  assert.throws(()=>accept(db,{expectedVersion:4}),/stale command/);
  assert.throws(()=>accept(db,{revisionId:'r2',expectedVersion:4}),/incomplete/);
  assert.throws(()=>db.exec("UPDATE checks SET revision_id='r2' WHERE run_id='qa1'"), /FOREIGN KEY/);
  suite(db,2,'r2');
  assert.throws(()=>accept(db,{revisionId:'r2'}),/stale command/);
  assert.deepEqual(accept(db,{revisionId:'r2',expectedVersion:4}),{version:5,seq:1});
});

test('写事件中途失败时回滚任务和幂等记录', t => {
  const db=fixture(t);
  suite(db,1);
  db.exec("CREATE TRIGGER disk_error BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'write error'); END;");
  assert.throws(()=>accept(db),/write error/);
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id='t'").get().status,'in_review');
  assert.equal(db.prepare('SELECT count(*) AS n FROM commands').get().n,0);
});

test('工位跨工作空间隔离，结果未知时锁定工位，允许独立排队', t => {
  const db=fixture(t);
  const start=db.prepare(`INSERT INTO runs(id,workspace_id,task_id,employee_id,kind,attempt,status,root_id)
    VALUES (?,'p','t',?,'implementation',?,?,'web')`);
  assert.throws(()=>start.run('wrong','other',1,'running'),/FOREIGN KEY/);
  start.run('second','dev',2,'unknown');
  assert.throws(()=>start.run('third','dev',3,'starting'),/UNIQUE/);
  start.run('third','dev',3,'queued');
  assert.throws(()=>db.exec("UPDATE tasks SET current_revision_id='r1' WHERE id='u'"),/FOREIGN KEY/);
  assert.throws(()=>db.exec("UPDATE revisions SET tree_hash='different'"),/immutable/);
});

test('审批必须与运行匹配，拒绝过期和重复决策', t => {
  const db=fixture(t);
  db.exec(`INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt,status,root_id)
    VALUES ('dev2','p','t','dev','implementation',2,'waiting_approval','web');
    INSERT INTO approvals (id,run_id,connection_epoch,request_id,scope_json,expires_at)
      VALUES ('a','dev2','conn1','req','{"op":"fileChange"}',90);`);
  const resolve=db.prepare(`UPDATE approvals SET status='approved',resolved_at=?1
    WHERE id='a' AND run_id=?2 AND status='pending' AND expires_at>?1
    AND connection_epoch=?3
    AND EXISTS (SELECT 1 FROM runs WHERE id=?2 AND status='waiting_approval')`);
  const approve=(time,run,epoch='conn1')=>resolve.run({'?1':time,'?2':run,'?3':epoch}).changes;
  assert.equal(approve(91,'dev2'),0);
  assert.equal(approve(20,'dev1'),0);
  assert.equal(approve(20,'dev2','conn2'),0);
  assert.equal(approve(21,'dev2'),1);
  assert.equal(approve(22,'dev2'),0);
  assert.throws(()=>db.exec("UPDATE approvals SET status='declined' WHERE id='a'"),/already resolved/);
});

test('工作空间可无目录，工位号局部唯一，空闲员工和草稿也不能直接转移', t => {
  const db=fixture(t);
  db.exec(`INSERT INTO workspaces (id,name) VALUES ('empty','空办公室');
    INSERT INTO employees VALUES ('solo','empty','01','新成员','评审');
    INSERT INTO tasks (id,workspace_id,title) VALUES ('note','empty','讨论需求');
    INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt)
      VALUES ('talk','empty','note','solo','review',1);`);
  assert.throws(()=>db.exec("INSERT INTO employees VALUES ('dup','empty','01','重复','设计')"),/UNIQUE/);
  assert.throws(()=>db.exec("UPDATE employees SET workspace_id='x' WHERE id='qa'"),/employee cannot change/);
  assert.throws(()=>db.exec("UPDATE tasks SET workspace_id='x' WHERE id='u'"),/task cannot change/);
  assert.throws(()=>db.exec("UPDATE runs SET root_id='web' WHERE id='talk'"),/immutable/);
});

test('目录全局唯一，主根最多一个，写运行只能绑定本空间授权的一个根', t => {
  const db=fixture(t);
  assert.throws(()=>db.exec("INSERT INTO workspace_roots VALUES ('dup','x','/example',0,'read')"),/UNIQUE/);
  assert.throws(()=>db.exec("UPDATE workspace_roots SET is_primary=1 WHERE id='srv'"),/UNIQUE/);
  const insert=db.prepare(`INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt,root_id)
    VALUES ('edit','p','u','dev','implementation',1,?)`);
  assert.throws(()=>insert.run(null),/CHECK/);
  assert.throws(()=>insert.run('other-root'),/FOREIGN KEY/);
  assert.throws(()=>insert.run('docs'),/read only/);
  insert.run('srv');
  assert.throws(()=>db.exec("UPDATE runs SET root_id='web' WHERE id='edit'"),/immutable/);
  assert.throws(()=>db.exec("UPDATE workspace_roots SET access_mode='read' WHERE id='srv'"),/root in use/);
  db.exec("UPDATE runs SET status='interrupted' WHERE id='edit'");
  db.exec("UPDATE workspace_roots SET access_mode='read' WHERE id='srv'");
  assert.throws(()=>db.exec("UPDATE runs SET status='running' WHERE id='edit'"),/new run/);
});

test('暂停禁止入队与启动，已有执行可收尾，归档后须先恢复为暂停', t => {
  const db=fixture(t);
  const dispatch=db.prepare(`INSERT INTO runs (id,workspace_id,task_id,employee_id,kind,attempt,status)
    VALUES (?,'p','u','qa','review',?,?)`);
  const state=db.prepare("UPDATE workspaces SET status=? WHERE id='p'");
  dispatch.run('ongoing',1,'running');
  dispatch.run('waiting',2,'queued');
  state.run('paused');
  assert.throws(()=>dispatch.run('new',3,'queued'),/inactive/);
  assert.throws(()=>db.exec("UPDATE runs SET status='starting' WHERE id='waiting'"),/inactive/);
  db.exec("UPDATE runs SET status='completed' WHERE id='ongoing'");
  assert.throws(()=>state.run('archived'),/unfinished/);
  state.run('active');
  db.exec("UPDATE runs SET status='starting' WHERE id='waiting'");
  assert.throws(()=>state.run('archived'),/unfinished/);
  db.exec("UPDATE runs SET status='unknown' WHERE id='waiting'");
  assert.throws(()=>state.run('archived'),/unfinished/);
  db.exec("UPDATE runs SET status='interrupted' WHERE id='waiting'");
  state.run('archived');
  assert.throws(()=>dispatch.run('new',3,'running'),/inactive/);
  assert.throws(()=>state.run('active'),/restore workspace to paused/);
  state.run('paused');
  assert.throws(()=>dispatch.run('new',3,'queued'),/inactive/);
  state.run('active');
  dispatch.run('new',3,'running');
});

test('不同办公室不能验收对方成果、复用对方幂等结果或伪造跨空间事件', t => {
  const db=fixture(t);
  suite(db,1);
  assert.throws(()=>accept(db,{workspaceId:'x'}),/incomplete/);
  accept(db);
  assert.throws(()=>accept(db,{workspaceId:'x'}),/idempotency conflict/);
  assert.throws(()=>db.exec(`INSERT INTO events (type,workspace_id,task_id,version,payload_json)
    VALUES ('task.accepted','x','t',4,'{}')`),/FOREIGN KEY/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE workspace_id='x'").get().n,0);
});
