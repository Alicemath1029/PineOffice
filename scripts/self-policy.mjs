// Trusted checkout only. There is no project-supplied command, reporter, skip list or threshold.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const digest = (data) => createHash('sha256').update(data).digest('hex')
export const hash = (object) => digest(JSON.stringify(object))
export const limits = { logBytes: 8 << 20, sourceBytes: 32 << 20, files: 2000, oldSpaceMiB: 4096 }
export const image = 'node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f'

export function checks(files, tools) {
  const suites = files.filter((file) => /^tests\/[^/]+\/[^/]+\.test\.ts$/.test(file))
  const withoutGit = suites.filter(
    (file) =>
      file.startsWith('tests/workspace/') ||
      file === 'tests/checkout/web-checks.test.ts' ||
      file === 'tests/domain/general-migration.test.ts',
  )
  const node = (id, seconds, ...args) => ({
    id,
    seconds,
    command: [tools.node, '--max-old-space-size=' + limits.oldSpaceMiB, ...args],
  })
  const test = ['--test', '--test-concurrency=4', '--test-reporter=tap']
  const tsc = 'node_modules/typescript/bin/tsc'
  return [
    {
      id: 'dependencies',
      seconds: 120,
      command: [
        tools.pnpm,
        'install',
        '--frozen-lockfile',
        '--offline',
        '--ignore-scripts',
        '--package-import-method=copy',
        '--store-dir',
        tools.store,
        '--cache-dir',
        tools.cache,
      ],
    },
    node('types', 120, tsc, '-p', 'tsconfig.json', '--noEmit'),
    node('server', 120, tsc, '-p', 'tsconfig.server.json'),
    node('web', 120, 'node_modules/vite/bin/vite.js', 'build', 'apps/web', '--outDir', '../../dist/web'),
    node(
      'node',
      600,
      '--import',
      'tsx',
      ...test,
      'bridge.test.mjs',
      'docs/contracts/schema.test.mjs',
      ...suites,
    ),
    // The Git import compatibility test runs in the complete suite above.
    node(
      'without-git',
      420,
      '--import',
      'tsx',
      '--import',
      './tests/workspace/without-git.mjs',
      ...test,
      '--test-skip-pattern=普通目录拒绝隐含',
      ...withoutGit,
    ),
    node(
      'browser',
      900,
      'node_modules/@playwright/test/cli.js',
      'test',
      '-c',
      'tests/browser/playwright.config.ts',
      '--reporter=json',
    ),
    node('scene', 120, 'tests/scene/browser.mjs'),
    node('portraits', 120, 'tests/scene/portraits.mjs'),
    node('performance', 150, 'tests/scene/perf.mjs'),
    node('recovery', 150, 'scripts/self-smoke.mjs'),
    node('upgrade', 180, 'scripts/upgrade-smoke.mjs'),
  ]
}

function tap(id, output) {
  const match = output
    .trim()
    .match(
      /\n1\.\.(\d+)\n# tests (\d+)\n# suites 0\n# pass (\d+)\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+$/,
    )
  assert.ok(match && match[2] === match[3], 'TAP 不完整或含未通过的测试')
  const names = [...output.matchAll(/^ok (\d+) - (.+)$/gm)]
  const count = Number(match[2])
  assert.ok(
    count >= (id === 'node' ? 460 : 184) &&
      names.length === Number(match[1]) &&
      count === output.match(/^ *ok \d+ - /gm)?.length,
    '缺少测试',
  )
  assert.ok(names.every((m, i) => Number(m[1]) === i + 1 && !/ # (SKIP|TODO)/.test(m[2])))
  const markers = [
    '真实挂载、提交、卸载、导出和发布',
    '真实挂载 · 服务写入后中断',
    '真实挂载 · 发布成功后丢失响应',
    '真实存储 · 仅恢复 SQLite',
    '真实挂载 · 解决冲突后保留独立集成版本',
    '真实挂载 · 完整还原已发布的集成',
    '真实存储 · v11 备份还原抗中断和篡改',
    '真实存储 · 空分支审批、删除与结果核对',
    '真实挂载 · 主分支已前进但发布回执尚未落库时服务中断',
    '真实挂载 · 独立集成版本封存后服务中断',
    '真实挂载 · 版本化目标并行交付、固定输入集成、独立复验与人工完成',
    '目标 · 草稿无副作用、拒绝环/缺失依赖/跨办公室',
    '目标 · 预算耗尽和未回报用量阻断下游 · unknown',
    '目标 · 撤销授权后隔离迟到答复 · deadline',
    '目标 · 撤销授权后隔离迟到答复 · emergency',
    '目标 · 明确页面失败按项目重试上限返工，保留每轮证据 · 1',
    '研发目标 · 排队事务提交后进程中断，重启只执行一次',
    '研发目标 · 模型接单后进程中断，重启保留未知结果并阻断重放',
    '研发目标 · 同一工作室只允许一个进程推进已授权计划',
    '快照恢复在预约和重启时都检查紧急停止',
    '快照恢复拒绝回退计费清单和项目预算',
    '真实挂载 · 策略试用保留完整检查、独立采纳、退化自动回退',
    '策略改进 · 时间留出拒绝退化或没有收益',
    '策略改进 · 返工去重、凭证篡改、并发审批与紧急停止',
    '策略改进 · 授权过期、配置漂移、重启均不重放',
    '策略改进 · 仅本机所有者可操作，拒绝越权或注入门禁',
    '策略改进 · 远程入口不提供策略历史和审批',
    '策略改进 · 试用中撤回保留已开工验证',
    '策略改进 · 不追溯已派单任务，限次耗尽且无改善不能采纳',
    '策略改进 · 暂停交接时取消目标也会关闭待核对试用',
    '策略改进 · 试用与采纳后复核固定证据，替换报告立即回退',
    '快照恢复拒绝回退策略审计，试用与采用期间禁止备份',
    '离线备份拒绝仍在试用或采用的策略',
    '首次写入核对固定主版本，挂载异常不启动模型',
    '保存回执丢失阻断定时和手工写入、发布与紧急解除',
    '人工核对拒绝挂载、残余文件、过期观察与竞争关闭',
    '离线归档逐份核对结案回执、租约和私有分支',
    '较早排队的写任务在前一租约保留后不启动模型',
    '租约结案独立复核集成版本与最终候选',
    '工作区人工核对仅限本机所有者，紧急停止下可核对、不可建项目',
    '选择文件夹期间紧急停止，不导入或追加项目授权',
    '真实挂载 · 丢失保存回执后核对私有分支、关闭租约和离线复查',
    '终态运行仍在卸载时不发布',
    '紧急停止阻断登记和恢复授权',
    '远程所有者不能读取租约核对回执',
    '目录删除与子项修改冲突，调换来源和换基线',
    '目录被文件替换与子项修改冲突，调换来源和换基线',
    '目标 · 暂停派单期间仍核对异常并中断同代并行工作 · unknown',
    '目标 · 暂停时保留正常答复',
    '快照不能抹去中断的 Git 操作',
    '自建项目降为只读或移除后，旧快照不能恢复授权',
    '快照保留工作区人工核对的命令回执',
    '个人筛选视图不写入共享事件，恢复前仍会检查其变更',
    '自建项目 read 后在紧急停止期间核对正式版本',
    '重新授权先核对归属与路径，错选不导入',
    '自建项目仅本机所有者显式恢复写入',
    '只读副本正常释放，中断丢失回执后跨重启保全',
    '发现旧库验证副本，转存后事务中断只补记回执',
    '首次导入丢失外部回执',
    '只读执行器额外写入未登记内容时保留现场',
    '协作者与远程所有者无权转存副本',
    '项目创建前中断，未决意图阻断备份',
    '恢复快照不能放松页面验收或容器要求',
    '快照保护配置、授权、核账和导出副本',
    '目标 · 待复核只读工单允许调整优先级',
    '目标 · 关联交付先完成目标再允许发布',
    '目标 · 账单补齐未回报用量只影响累计',
    '协作审查绑定完整候选，只读调用迟到后标注旧修订',
    '历史分页按事件游标同步，三千条长答复',
    '增量替换同一工单的修订证据',
    '工程协作 · 真实挂载与断网构建、有限返工、独立审查及人工验收',
    '工程配置 · 启用、预览和撤回均需本机核对基线与隔离授权',
    '仓库索引 · 同号并发合并，基线推进后阻止旧确认并保留已完成命令的回执',
    '工程规划 · 索引只能由规划器生成，编辑不得替换来源或撤掉独立审查',
    '索引交接 · 模型拟案、文字返工和已验收方案只关联同一项目与基线',
    '仓库索引 · 只暂停同项目派发，解锁后心跳自动执行一次',
    '仓库索引 · 等待不延长授权时限，过期后解锁不派发',
    '仓库索引 · 急停使在途导出失效，解除后不自动恢复目标',
    '仓库索引 · 导出失败清理目录和锁，同号重试可正常创建草稿',
    '仓库索引 · 跨办公室拒绝读取，导出期间基线变化不保存草稿',
    '工程续作 · 真实挂载复用旁支、修复失败版本并在验收后追加需求',
    '工程规划 · 启用新增 Node 测试后在固定实现上补测并独立审查',
    'Web 运行器 · 未授权与提前取消都不会启动服务',
    'Web 运行器 · 构建、启动、健康检查失败或凭据不完整都回收本次断网容器',
    'Web 运行器 · 真实 HTTPS、并发服务隔离、跨源拦截与中途停止',
    '浏览器返工 · 只依赖可信失败分类，限制新增用例路径，跳过的检查不参与故障定位',
    '浏览器返工 · 仅验收最终候选，保留已通过的业务步骤并重新独立审查',
    '浏览器返工 · 相同检查位置再次失败即停止，耗时变化不能触发重试',
    '浏览器返工 · 源码问题不转给测试写入者，提示对应步骤',
    '浏览器返工 · 环境超时停止派单',
    '浏览器返工 · 定位失败缺少截图时禁止自动修复',
    '浏览器返工 · 真实容器提议拒绝修改定位路径之外的测试',
    '原工程配置保持历史检查集，显式授权的浏览器策略封存两端要求',
    '定位模板只允许逐行调整选中的表达式，保留断言和所有其它字节',
    '前置故障后明确记录未执行，禁止把错误或跳过计为通过',
    'v15 迁移保留研发交付、稀疏行号、在途运行与原有约束',
    'v15 重建中断后仍可只读打开原 v14，再次启动完整迁移',
    'v15 升级保留两类交付、未知运行和急停，迁移中断回到原库且拒绝受管接管',
    '通用交付必须逐轮验收，不能混用源码修订和仓库权限',
    '快照在预约和恢复时均拒绝回退通用任务与命令回执',
    '智能协作 · 模型只拟订计划，重启后单次授权并校验依赖和用量',
    '智能协作 · 缺少原文先澄清，模型越权和伪造验收要求均阻断',
    '智能协作 · 执行中请求澄清，已停止的并行步骤不能继续汇总',
    '智能协作 · 工作中建议新分工需再确认，退回沿用要求、材料和意见',
    '智能协作 · 预算整批预留、过期预览、全局停止与文字证据变动',
    '智能协作 · 规划入口限所有者，拒绝伪造步骤和远程研发草稿',
    '智能协作 · 跨办公室、未验收和过期方案均不能转入研发',
    '智能协作 · 只读建议保存草稿与正式授权分离，项目变化后旧摘要失效',
    '智能协作 · 真实挂载复合方案验收后单次交接，独立复验和人工完成',
    '通用协作 · 无仓库并行分工、固定输入、逐项验收与重放',
    '通用协作 · 返工保留材料，旧版、跨工作流和篡改结果无法通过',
    '通用协作 · 预算整批预留、策略漂移与离线拒绝',
    '通用协作 · 成员失败、整轮取消和紧急停止都阻断汇总',
    '通用协作 · 重启后在途结果转人工核对，禁止重放和沿用旧授权',
    '通用协作 · 已派发后失联须人工核对，停止和用量限制阻断迟到回复',
    '通用协作 · 锁定步骤和材料，前序结果异常时禁止发起汇总',
    'v11 旧候选升级后可下载并核对未知发布，不能冒用当前验收凭证',
    '自建项目 detach 后在紧急停止期间人工裁决',
  ]
  if (id === 'node')
    markers.push(
      '工程验收 · 按职责区分源码与测试，所有步骤保护脚本、配置和依赖',
      '工程验收 · 冻结脚本、锁文件、已有测试和指定用例',
      '工程验收 · 排除凭据与依赖，拒绝未授权路径',
      '工程验收 · 真实断网构建、独立测试、失败定位和摘要核对',
      '工程验收 · 取消在途检查后清理容器',
      '仓库理解 · 从工作区识别技术栈、规范和跨包依赖',
      '仓库理解 · 需求、内容与索引摘要绑定，顺序和导出目录不影响结果',
      '仓库理解 · 排除敏感路径、隐藏目录、依赖、链接与生成物',
      '仓库理解 · 不执行项目和脚本，清单异常或包管理器冲突时显式降级',
      '仓库理解 · 大文件、过深目录、导入数量和模型摘要均有界',
      '工程规划 · 独立审查不得兼任写入、改变目标版本或追加步骤',
      '工程审查 · 只有单一通过结论和非空依据才能继续',
      'CLI 先读需求点名的源码，保留 task 文件并排除独立密钥前缀',
      '工程分工在试写与审批前整批拒绝越界提议，合法文件仍可交付',
      '工程验收 · 仅发现新增 Node 测试，保护固定选择与旧版指纹',
      '工程验收 · 只反馈可核对的类型与测试位置，屏蔽敏感输出',
      '工程验收 · 新增测试在独立容器复核，失败可追溯且不能取代固定测试',
      '仓库理解 · 定位关联声明和引用时只返回受限标识符、路径和行号',
      '代码替换 · 同一原文多处修改与整文件提议混用，保留原始换行和特殊字符',
      '代码替换 · 整批拒绝歧义、重叠、不在快照内、敏感拼接和权限冲突',
      '代码替换 · 审批期间任一旧文件变化时拒绝全部已提议的新旧文件',
      '代码替换 · 最后一个暂存文件丢失时撤回已写入的其他文件',
      '工程上下文 · 按符号截取大文件，只允许局部修改已见原文，保留未展示的上下文',
      '工程上下文 · 优先保留点名文件，固定输入必须完整且不过度补充无关内容',
      '工程续作 · 逆序分叉图重算全部下游，保留通过的旁支并重新审查',
      '工程续作 · 不复用未通过的并行输入，不允许跳过授权、切换基线或修改审查',
      '工单检索验收 · 标题和说明按字面匹配，关键词去空格、英文忽略大小写，软删后不可见',
      '工单检索验收 · 负责人和状态与关键词取交集，更新时间包含起点且排除终点',
      '工单检索验收 · 历史超过五十条按创建顺序倒序翻页，中途新建不重复不遗漏',
      '工单检索验收 · 访客限本办公室，匿名和已撤销账号不可读取结果',
      '工单检索验收 · 非法状态、成员标识、时间和分页参数均返回请求错误',
      '工程上下文 · 返工诊断优先定位深处的失败行，不改变独立审查范围',
      '工程上下文 · 返工复核可附带已恢复的依赖，优先保留全部变更且过滤敏感文件',
      '标题和说明匹配忽略英文大小写与首尾空格，并按字面搜索',
      '负责人、状态和更新时间范围取交集，并遵守起始包含结束排除边界',
      '按 rowid 倒序返回 20 条，并用 before 游标继续读取',
      '严格校验搜索参数',
      '我的筛选视图 · 同账号双会话同步，重复命令只落一次，并发更名只有一个版本生效',
      '我的筛选视图 · 同名账号、工作室与命令回执隔离，访客只读，快照及错误无私有内容',
      '我的筛选视图 · 重启保留视图和幂等回执，撤销同时关闭两台设备的读写权限',
      '我的筛选视图 · 严格限定字段、日期和长度，重名拒绝，两个并发请求争取最后一个名额',
      '我的筛选视图 · 归档后保留可读记录，所有者与协作者均不能发起变更',
      '智能规划 · 区分解释、资料编辑、只读检查、研发和跨领域交接',
      '智能规划 · 缺少材料和请求外部操作时提出澄清，文字替代由所有者明确',
      '智能规划 · 提示仅传需求，结构拒绝越权字段、截断和包裹文本',
      '智能规划 · 原始路由、验收标准与指定步数均不可被规划员改写',
      '智能规划 · 拒绝循环、缺失依赖、不完整汇总和只读步骤引入多份写入',
      '智能规划 · 角色按专长与负载匹配，人员不足可顺序兼任并保留依赖',
      '智能规划 · 研发转化沿用原始需求、可信人员权限和目标限额',
      '智能规划 · 复合方案须先验收，交接摘要完整保留且长文显式标注',
      '规划评测 · 二十项中英文场景覆盖分工、依赖与澄清',
      '规划评测 · 外录三组结果按同题汇总，不从路由推断质量',
      '规划评测 · 缺失、重复、错版和无效读数拒绝比较',
      '动态分工 · 简答、翻译与邮件润色只派一人，分析和策划按需协作',
      '动态分工 · 全局匹配保留关键专长，不依赖岗位和研发分工',
      '动态分工 · 历史验收按能力积累，结合当前负载与自定义专长',
      '动态分工 · 自动缩减与明确指定人数，拒绝重复和离职成员',
      '动态分工 · 专长和职业名称不能增加工具权限或更改执行器',
      '动态分工 · 无固定岗位也可招聘，通用专长和自定义能力共同保留',
      '通用文字会话禁用工具、网络、续接和项目上下文，拒绝越权事件',
      'Claude 和 Gemini 仅接收本轮文字，保留用量核算且拒绝工具结果',
      '通用任务经容器核验完整文字，不加载项目或执行文件提案',
      '宿主部署 · 固定 HTTPS 入口、单写者与默认离线',
      '宿主部署 · 仅向回环发送无凭据就绪探测，拒绝异常响应',
      '远程入口 · 独立私有目录，拒绝链接、重叠和已占用路径',
      '远程入口 · 并发兑付、会话隔离、过期与只读就绪状态',
      '远程入口 · 真实进程仅从私有通道签发，退出后释放路径',
      '桌面增强 · 原生管道申请同一回环服务的独立浏览器入口',
      '旧版升级前备份可独立读回',
      '升级中遇到表结构冲突',
      '真实 npm 离线缓存',
      '非 root Docker',
      '模型容器任务从 HTTP 派发到验收',
      'v12 正常升级保留旧库、Git 工作室和已用预算',
      '全局停止只允许本机所有者操作',
      '审批、排队和模型在提交停止事务后一并撤销',
      '远程所有者不能读取或更改紧急停止',
      '遗留 Git 操作要逐次确认数量',
      '升级制品 · 离线固定依赖和目录摘要',
      '升级制品 · 拒绝锁漂移、链接、越界文件和写入已有位置',
      '升级制品 · 并发安装只有一个写入者',
      '升级入口 · 拒绝跨站、越权和路径旁路',
      '升级入口 · 暂停立即拒绝新流量，旧写入排空后才能切换，延迟请求不跨代',
      '升级入口 · 重定向、响应异常或丢失回执均不重放写入',
      '升级入口 · 拒绝协议切换并对停滞的上游响应限时排空',
      '升级数据 · v12 离线副本升级后兼容交接，原库不变，未知版本和结构拒绝切换',
      '升级数据 · 使用与受管实例相同的独占锁，交接前后核对身份和所有行',
      '升级数据 · 在途、未知、定时、研发目标、未关闭租约和紧急停止均阻止交接',
      '升级数据 · 未授权目录、待还原、SQLite 侧文件链接和外键损坏拒绝切换',
      '升级控制 · 单写者、代次、命令重放与停机核对',
      '本机所有者核账 · 后设单价不回填',
      '升级控制 · 首次试开中断保留原现场',
      '升级控制 · 旧日志仅有未确认写入总数',
      '升级数据 · 核对时拒绝命令摘要',
      '升级入口 · 旧 v13 的大列表分页与共享续期',
      '受管实例 · 六千办公室只探测摘要',
      '受管实例 · 转发意图先落盘',
      '升级控制 · 回滚学习按时间留出验证，拒绝重复版本和不完整历史',
      '升级控制 · 观察试用绑定候选、时限、代次并只生效一次',
      '升级数据 · 普通 v13 保留紧急停止与历史，升级 v14 后拒绝受管交接',
      '人工门禁 · 升级必须具有不同制品和完整且唯一的恢复凭证',
      '受管实例 · 仅允许隔离空办公室，排空期间拒绝新增写入',
      '受管实例 · 旧库、业务数据目录和待还原状态不得自动接管',
      '受管实例 · 旧排队、未知运行、预览、定时任务和挂载现场不重放',
      '受管实例 · 真实 LayerFS 子进程交接排空、独占和父进程断开',
      '受管实例 · 会话隔离与普通会话期限',
      '受管实例 · 跨过十二小时的探测和路由共享续期',
      '受管实例 · 续期失败关闭访问且不重放写入',
      '受管实例 · 旧 v13 登录在原期限内可用，不能绕过续期',
      'Git 分支已创建但完成事务中断，重启拒绝旧快照并保留未确认回执',
    )
  for (const marker of markers)
    assert.ok(
      names.some((m) => m[2].includes(marker)),
      '缺少验收证据 ' + marker,
    )
  return { passed: count }
}

function playwright(output) {
  const report = JSON.parse(output)
  const counts = { desktop: 0, mobile: 0 }
  const screenshots = {}
  const required = new Map([
    ['工程验收 · 固定镜像配置、确认撤回和基线校验', 'desktop'],
    ['工程研发 · 读取仓库、并行计划与独立审查草稿', 'desktop'],
    ['手机进度 · 在已加载但不在最近三条内的工单中搜索并返回', 'mobile'],
    ['手机进度搜索 · 标题、说明和状态交集', 'mobile'],
    ['工程目标 · 精准返工预览、来源核对与重新授权', 'desktop'],
    ['全局搜索控制 · 桌面组合筛选、整天边界与历史分页详情', 'desktop'],
    ['工程目标 · 单人多人统计和交付后继续开发', 'mobile'],
    ['全局搜索控制 · 手机延迟、失败恢复、重置与历史详情', 'mobile'],
    ['手机全局搜索 · 高级筛选、分页、重置和详情', 'mobile'],
    ['工程目标 · 浏览器报告只显示同一修订和验证的截图，保留返工来源', 'desktop'],
    ['我的筛选视图 · 桌面保存、手机应用和管理、刷新后保持一致', 'mobile'],
    ['智能规划 · 模型建议独立授权、交接与逐项验收', 'desktop'],
    ['智能规划 · 复合任务先验收方案再保存研发草稿', 'desktop'],
    ['智能规划 · 无执行器仍可预览、不派单', 'desktop'],
    ['智能规划 · 手机澄清、暂停调整和离线保护', 'mobile'],
    ['通用任务 · 无仓库分工、退回重做、逐项验收与能力成长', 'desktop'],
    ['通用任务 · 核对未知状态后重新授权，停止整轮分工', 'desktop'],
    ['通用任务 · 手机答复、离线保护与成员只读', 'mobile'],
    ['通用任务 · 没有执行器也可预览分工', 'desktop'],
    ['招聘、配置工具与外观、分工和交接后历史可查', 'desktop'],
    ['手机可修改默认成员并预览造型', 'mobile'],
    ['LayerFS · 冲突预览与人工选择', 'desktop'],
    ['LayerFS · 版本中心核对丢失卸载回执的工作区', 'desktop'],
    ['远程 LayerFS · HTTPS 独立挂载、验收、源码与发布', 'desktop'],
    ['手机进度 · 远程审批、成员只读与未决任务跟踪', 'desktop'],
    ['手机进度 · 查看证据、退回、重验和返回', 'mobile'],
    ['移动 Web · 独立入口、网络恢复、会话切换与退出', 'mobile'],
    ['LayerFS · 授权项目在独立挂载中交付', 'desktop'],
    ['LayerFS · 研发目标重新规划、授权、自动返工与人工复核', 'desktop'],
    ['LayerFS · 策略改进离线评测、人工试用与撤回', 'desktop'],
    ['分页打开历史工单，按需加载完整答复', 'desktop'],
    ['跨越事件窗口重建看板时保留未保存的编辑', 'desktop'],
    ['版本中心在目标待复核时保留下载', 'desktop'],
    ['本机所有者核对历史导入、自建项目写授权与验证副本', 'mobile'],
    ['协作审查标明候选和运行，按账单核对缺失用量', 'mobile'],
    ['Git 兼容 · 移动端紧急停止、刷新后仍锁定和人工解除', 'mobile'],
  ])
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      assert.ok(spec.ok && spec.tests.length)
      for (const test of spec.tests) {
        assert.ok(Object.hasOwn(counts, test.projectName))
        assert.ok(
          test.status === 'expected' &&
            test.expectedStatus === 'passed' &&
            test.results.length === 1 &&
            test.results[0].status === 'passed',
          '浏览器检查未通过、跳过或重跑',
        )
        for (const [title, project] of required)
          if (test.projectName === project && spec.title.startsWith(title)) required.delete(title)
        const views = spec.title.startsWith('我的筛选视图 · 桌面保存、手机应用和管理、刷新后保持一致')
        if (views || spec.title.startsWith('全局搜索控制 · ')) {
          const attachment = views ? '筛选视图' : 'global-search'
          const key = views ? 'filterViews' : test.projectName
          const files = test.results[0].attachments?.filter(
            (a) => a.name === attachment && a.contentType === 'image/png',
          )
          assert.equal(files?.length, 1, '截图缺失或重复 ' + attachment)
          const bytes = Buffer.from(files[0].body, 'base64')
          assert.ok(
            bytes.length > 32 &&
              bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
              bytes.toString('ascii', 12, 16) === 'IHDR',
            '截图格式错误',
          )
          const width = bytes.readUInt32BE(16),
            height = bytes.readUInt32BE(20)
          assert.ok(
            views
              ? test.projectName === 'mobile' && width === 320 && height === 720
              : (test.projectName === 'mobile' ? width === 320 : width >= 1024) && height >= 600,
            '截图视口不匹配',
          )
          assert.ok(!Object.hasOwn(screenshots, key))
          screenshots[key] = { width, height, digest: digest(bytes) }
        }
        counts[test.projectName]++
      }
    }
    for (const child of suite.suites ?? []) visit(child)
  }
  visit(report)
  const { expected, skipped, unexpected, flaky } = report.stats
  assert.ok(!report.errors.length && skipped === 0 && unexpected === 0 && flaky === 0)
  assert.ok(
    required.size === 0 &&
      counts.desktop >= 52 &&
      counts.mobile >= 21 &&
      expected === counts.desktop + counts.mobile,
  )
  assert.ok(screenshots.desktop && screenshots.mobile && screenshots.filterViews)
  return { ...counts, screenshots }
}

// Validate actual evidence, both on capture and on offline review. An exit code alone is insufficient.
export function evidence(id, stdout) {
  switch (id) {
    case 'node':
    case 'without-git':
      return tap(id, stdout)
    case 'browser':
      return playwright(stdout)
    case 'upgrade': {
      const result = JSON.parse(stdout)
      // Reject extra output, duplicate keys, and multiline reports.
      const line = JSON.stringify(result)
      assert.ok(stdout === line || stdout === line + '\n', '升级演练只接受单行 JSON')
      const { artifact, baseline } = result
      for (const value of [artifact, baseline]) assert.match(value, /^[a-f0-9]{64}$/)
      assert.notEqual(artifact, baseline, '升级演练须使用不同制品')
      assert.deepEqual(result, {
        artifact,
        baseline,
        schema: 13,
        isolated: true,
        denyMigration: true,
        exclusive: true,
        rollback: true,
        observationTrial: true,
        retainedWrites: true,
        stable: true,
        recovered: true,
      })
      return result
    }
    case 'performance': {
      const result = JSON.parse(stdout)
      assert.ok(result.scope === 'isolated' && result.platform === 'darwin' && result.cpu === 'Apple M4')
      assert.deepEqual(result.viewport, [1440, 900])
      assert.ok(
        result.chromium &&
          result.gpu &&
          result.gpu !== 'unknown' &&
          result.view === 'walk' &&
          result.employees === 3,
      )
      assert.ok(Number.isFinite(result.elapsedSeconds) && result.elapsedSeconds >= 59)
      assert.ok(
        Number.isFinite(result.p95Ms) && result.p95Ms > 0 && result.p95Ms <= 40,
        'P95 超出 40 ms 帧预算',
      )
      return result
    }
    case 'scene':
      assert.match(
        stdout,
        /3D interaction, keyboard, touch, effects, roster, reduced motion and fallback checks passed\./,
      )
      break
    case 'portraits':
      assert.match(stdout, /All six transparent portraits match the current rigs\./)
      break
    case 'recovery':
      assert.match(
        stdout,
        /Isolated LayerFS readiness, local client cutover, crash rollback and restart passed\./,
      )
      break
    case 'dependencies':
      assert.match(stdout, /Done in .+ using pnpm v11\.25\.0/)
      break
    case 'web':
      assert.match(stdout, /built in /)
      break
    case 'types':
    case 'server':
      break
    default:
      throw new Error('未知验收项')
  }
  return {}
}
