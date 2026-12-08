import React, { useState, useEffect } from 'react';
import { 
  getOneYesStoredConfig, 
  saveOneYesStoredConfig, 
  register as oneYesRegister, 
  pullConfig as oneYesPullConfig, 
  pushConfig as oneYesPushConfig, 
  syncConfig as oneYesSyncConfig,
  diffConfigs,
  applySelectedDiff
} from '../utils/oneyesClient';
import { saveAiConfig } from '../services/aiService';

export default function OneYesSyncTab({
  profiles = [],
  onUpdateProfiles,
  aiConfig,
  setAiConfig
}) {
  const [oneyesStored, setOneyesStored] = useState(() => getOneYesStoredConfig());
  const [oneyesServerUrl, setOneyesServerUrl] = useState(() => getOneYesStoredConfig().serverUrl);
  const [oneyesEmail, setOneyesEmail] = useState(() => getOneYesStoredConfig().email);
  const [oneyesPassword, setOneyesPassword] = useState(() => getOneYesStoredConfig().password);
  const [oneyesRememberPwd, setOneyesRememberPwd] = useState(() => getOneYesStoredConfig().rememberPassword);
  const [oneyesShowPwd, setOneyesShowPwd] = useState(false);
  const [isOneyesSyncing, setIsOneyesSyncing] = useState(false);
  const [oneyesLoadingText, setOneyesLoadingText] = useState('');
  const [oneyesStatus, setOneyesStatus] = useState(null); // null | 'success' | 'error'
  const [oneyesMsg, setOneyesMsg] = useState('');

  // 对比状态
  const [diffResult, setDiffResult] = useState(null);
  const [selectedAccountKeys, setSelectedAccountKeys] = useState(new Set());
  const [syncAiChecked, setSyncAiChecked] = useState(false);
  const [syncCategoriesChecked, setSyncCategoriesChecked] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState(new Set());

  useEffect(() => {
    const cfg = getOneYesStoredConfig();
    setOneyesStored(cfg);
    setOneyesServerUrl(cfg.serverUrl);
    setOneyesEmail(cfg.email);
    setOneyesPassword(cfg.password);
    setOneyesRememberPwd(cfg.rememberPassword);
  }, []);

  const handleOneYesSync = async () => {
    if (!oneyesEmail.trim() || !oneyesPassword.trim()) {
      setOneyesStatus('error');
      setOneyesMsg('请输入 OneYes 账号邮箱与密码');
      return;
    }
    setIsOneyesSyncing(true);
    setOneyesLoadingText('正在进行端到端加密双向同步...');
    setOneyesStatus(null);
    setOneyesMsg('');
    try {
      saveOneYesStoredConfig({
        serverUrl: oneyesServerUrl,
        email: oneyesEmail,
        password: oneyesPassword,
        rememberPassword: oneyesRememberPwd
      });

      const res = await oneYesSyncConfig({
        serverUrl: oneyesServerUrl,
        email: oneyesEmail,
        password: oneyesPassword,
        localProfiles: profiles,
        localAiConfig: aiConfig,
        mergeStrategy: 'remote_first'
      });

      if (onUpdateProfiles && res.profiles) {
        onUpdateProfiles(res.profiles);
      }
      if (res.aiConfig && setAiConfig) {
        saveAiConfig(res.aiConfig);
        setAiConfig(res.aiConfig);
      }

      saveOneYesStoredConfig({
        lastSyncVersion: res.version,
        lastSyncTime: Date.now()
      });
      setOneyesStored(getOneYesStoredConfig());
      setOneyesStatus('success');
      setOneyesMsg(res.message);
    } catch (err) {
      setOneyesStatus('error');
      setOneyesMsg(err.message || '同步失败');
    } finally {
      setIsOneyesSyncing(false);
    }
  };

  // 执行对比
  const handleCompare = async () => {
    if (!oneyesEmail.trim() || !oneyesPassword.trim()) {
      setOneyesStatus('error');
      setOneyesMsg('请输入 OneYes 账号邮箱与密码');
      return;
    }
    setIsOneyesSyncing(true);
    setOneyesLoadingText('正在拉取云端配置并执行 Diff 对比...');
    setOneyesStatus(null);
    setOneyesMsg('');
    try {
      saveOneYesStoredConfig({
        serverUrl: oneyesServerUrl,
        email: oneyesEmail,
        password: oneyesPassword,
        rememberPassword: oneyesRememberPwd
      });

      const res = await oneYesPullConfig(oneyesServerUrl, oneyesEmail, oneyesPassword);
      if (!res.content || (!res.content.accounts && !res.content.profiles)) {
        throw new Error('云端尚无可用配置，无需对比');
      }

      const diff = diffConfigs({
        localProfiles: profiles,
        localAiConfig: aiConfig,
        localCategories: [],
        remoteContent: res.content
      });

      if (!diff) {
        throw new Error('对比解析失败');
      }

      // 默认勾选所有云端新增项与有变更项
      const defaultSelected = new Set();
      diff.accounts.forEach(a => {
        if (a.status === 'REMOTE_NEW' || a.status === 'MODIFIED') {
          defaultSelected.add(a.key);
        }
      });
      setSelectedAccountKeys(defaultSelected);

      // AI 配置有变更则默认勾选
      setSyncAiChecked(diff.aiConfig && (diff.aiConfig.status === 'REMOTE_NEW' || diff.aiConfig.status === 'MODIFIED'));

      // 分类有新增默认勾选
      const hasNewCat = diff.categories && diff.categories.some(c => c.status === 'REMOTE_NEW');
      setSyncCategoriesChecked(hasNewCat);

      // 默认展开所有存在变更的项
      const defaultExpanded = new Set();
      diff.accounts.forEach(a => {
        if (a.status === 'MODIFIED') defaultExpanded.add(a.key);
      });
      if (diff.aiConfig?.status === 'MODIFIED') defaultExpanded.add('ai_config');
      setExpandedKeys(defaultExpanded);

      setDiffResult(diff);
      setOneyesStatus('success');
      setOneyesMsg(`对比完成！云端版本 v${diff.version}，发现 ${diff.summary.remoteNewCount} 个新增，${diff.summary.modifiedCount} 个变更`);
    } catch (err) {
      setOneyesStatus('error');
      setOneyesMsg(err.message || '对比失败');
      setDiffResult(null);
    } finally {
      setIsOneyesSyncing(false);
    }
  };

  // 应用所选条目
  const handleApplySelected = () => {
    if (!diffResult) return;
    try {
      const { profiles: mergedProfiles, aiConfig: mergedAi, appliedCount } = applySelectedDiff({
        localProfiles: profiles,
        localAiConfig: aiConfig,
        localCategories: [],
        diffResult,
        selectedAccountKeys,
        syncAi: syncAiChecked,
        syncCategories: syncCategoriesChecked
      });

      if (onUpdateProfiles && mergedProfiles) {
        onUpdateProfiles(mergedProfiles);
      }
      if (mergedAi && setAiConfig) {
        saveAiConfig(mergedAi);
        setAiConfig(mergedAi);
      }

      saveOneYesStoredConfig({
        lastSyncVersion: diffResult.version,
        lastSyncTime: Date.now()
      });
      setOneyesStored(getOneYesStoredConfig());
      setOneyesStatus('success');
      setOneyesMsg(`按需合并成功！已应用 ${appliedCount} 个账户配置${syncAiChecked ? '及 AI 配置' : ''} (云端版本: v${diffResult.version})`);
      setDiffResult(null); // 返回主面板
    } catch (err) {
      setOneyesStatus('error');
      setOneyesMsg(err.message || '应用失败');
    }
  };

  const toggleSelectAccount = (key) => {
    setSelectedAccountKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleExpand = (key) => {
    setExpandedKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAllDifferences = () => {
    if (!diffResult) return;
    const next = new Set();
    diffResult.accounts.forEach(a => {
      if (a.status === 'REMOTE_NEW' || a.status === 'MODIFIED') next.add(a.key);
    });
    setSelectedAccountKeys(next);
    if (diffResult.aiConfig && (diffResult.aiConfig.status === 'REMOTE_NEW' || diffResult.aiConfig.status === 'MODIFIED')) {
      setSyncAiChecked(true);
    }
  };

  const selectAllRemote = () => {
    if (!diffResult) return;
    const next = new Set();
    diffResult.accounts.forEach(a => {
      if (a.remote) next.add(a.key);
    });
    setSelectedAccountKeys(next);
    if (diffResult.aiConfig?.remote) setSyncAiChecked(true);
    if (diffResult.categories?.length > 0) setSyncCategoriesChecked(true);
  };

  const clearAllSelected = () => {
    setSelectedAccountKeys(new Set());
    setSyncAiChecked(false);
    setSyncCategoriesChecked(false);
  };

  const handleOneYesPull = async () => {
    if (!oneyesEmail.trim() || !oneyesPassword.trim()) {
      setOneyesStatus('error');
      setOneyesMsg('请输入 OneYes 账号邮箱与密码');
      return;
    }
    setIsOneyesSyncing(true);
    setOneyesLoadingText('正在从云端拉取配置...');
    setOneyesStatus(null);
    setOneyesMsg('');
    try {
      saveOneYesStoredConfig({
        serverUrl: oneyesServerUrl,
        email: oneyesEmail,
        password: oneyesPassword,
        rememberPassword: oneyesRememberPwd
      });

      const res = await oneYesPullConfig(oneyesServerUrl, oneyesEmail, oneyesPassword);
      if (!res.content || (!res.content.accounts && !res.content.profiles)) {
        throw new Error('云端尚无可用配置');
      }

      const remoteAccounts = res.content.accounts || res.content.profiles || [];
      if (onUpdateProfiles && remoteAccounts.length > 0) {
        // 头像按各客户端本地保留：云端账号按 id/名称/地址匹配本地，沿用本地头像
        const merged = remoteAccounts.map(rAcc => {
          const local = profiles.find(p =>
            p.id === rAcc.id ||
            (p.name && rAcc.name && p.name === rAcc.name) ||
            (p.webDavUrl && rAcc.webDavUrl && p.webDavUrl === rAcc.webDavUrl) ||
            (p.endpoint && rAcc.endpoint && p.endpoint === rAcc.endpoint)
          );
          return local
            ? { ...rAcc, avatar: local.avatar || '', avatarUrl: local.avatar || local.avatarUrl || '', avatarDataUrl: local.avatarDataUrl || '' }
            : { ...rAcc, avatar: '', avatarUrl: '', avatarDataUrl: '' };
        });
        onUpdateProfiles(merged);
      }
      if (res.content.aiConfig && setAiConfig) {
        saveAiConfig(res.content.aiConfig);
        setAiConfig(res.content.aiConfig);
      }

      saveOneYesStoredConfig({
        lastSyncVersion: res.version,
        lastSyncTime: Date.now()
      });
      setOneyesStored(getOneYesStoredConfig());
      setOneyesStatus('success');
      setOneyesMsg(`拉取成功！已覆盖本地为云端 v${res.version} 配置 (共 ${remoteAccounts.length} 个账户)`);
    } catch (err) {
      setOneyesStatus('error');
      setOneyesMsg(err.message || '拉取失败');
    } finally {
      setIsOneyesSyncing(false);
    }
  };

  const handleOneYesPush = async () => {
    if (!oneyesEmail.trim() || !oneyesPassword.trim()) {
      setOneyesStatus('error');
      setOneyesMsg('请输入 OneYes 账号邮箱与密码');
      return;
    }
    if (profiles.length === 0) {
      setOneyesStatus('error');
      setOneyesMsg('本地无任何账户配置可上传');
      return;
    }
    setIsOneyesSyncing(true);
    setOneyesLoadingText('正在上传本地配置到云端...');
    setOneyesStatus(null);
    setOneyesMsg('');
    try {
      saveOneYesStoredConfig({
        serverUrl: oneyesServerUrl,
        email: oneyesEmail,
        password: oneyesPassword,
        rememberPassword: oneyesRememberPwd
      });

      const payload = {
        app: 'cloudchat',
        version: 1,
        updatedAt: Date.now(),
        // 头像为客户端本地设置，不上传云端
        accounts: profiles.map(p => ({ ...p, avatarUrl: '', avatar: '', avatarDataUrl: '' })),
        aiConfig
      };

      const newVer = await oneYesPushConfig(
        oneyesServerUrl, 
        oneyesEmail, 
        oneyesPassword, 
        payload, 
        `Web/Desktop 全量覆盖上传 (${profiles.length} 个配置)`
      );

      saveOneYesStoredConfig({
        lastSyncVersion: newVer,
        lastSyncTime: Date.now()
      });
      setOneyesStored(getOneYesStoredConfig());
      setOneyesStatus('success');
      setOneyesMsg(`上传成功！已推送本地配置至云端 (v${newVer}，共 ${profiles.length} 个账户)`);
    } catch (err) {
      setOneyesStatus('error');
      setOneyesMsg(err.message || '上传失败');
    } finally {
      setIsOneyesSyncing(false);
    }
  };

  const handleOneYesRegister = async () => {
    if (!oneyesEmail.trim() || !oneyesPassword.trim()) {
      setOneyesStatus('error');
      setOneyesMsg('请输入要注册的邮箱与密码');
      return;
    }
    setIsOneyesSyncing(true);
    setOneyesLoadingText('正在注册 OneYes 账号...');
    setOneyesStatus(null);
    setOneyesMsg('');
    try {
      await oneYesRegister(oneyesServerUrl, oneyesEmail, oneyesPassword);
      saveOneYesStoredConfig({
        serverUrl: oneyesServerUrl,
        email: oneyesEmail,
        password: oneyesPassword,
        rememberPassword: oneyesRememberPwd
      });
      setOneyesStored(getOneYesStoredConfig());
      setOneyesStatus('success');
      setOneyesMsg('注册成功！已为您自动登录 OneYes 配置中心');
    } catch (err) {
      setOneyesStatus('error');
      setOneyesMsg(err.message || '注册失败');
    } finally {
      setIsOneyesSyncing(false);
    }
  };

  // 渲染状态 Badge
  const renderStatusBadge = (status) => {
    switch (status) {
      case 'REMOTE_NEW':
        return <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">云端新增</span>;
      case 'MODIFIED':
        return <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/20 text-amber-400 border border-amber-500/30">存在变更</span>;
      case 'IDENTICAL':
        return <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-white/10 text-textMuted border border-white/10">两端一致</span>;
      case 'LOCAL_ONLY':
        return <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-blue-500/20 text-blue-400 border border-blue-500/30">本地独有</span>;
      default:
        return null;
    }
  };

  // --- 对比视图 ---
  if (diffResult) {
    const selectedCount = selectedAccountKeys.size + (syncAiChecked ? 1 : 0);

    return (
      <div className="flex flex-col gap-4 animate-fade-in text-sm">
        {/* 对比视图顶部导航栏 */}
        <div className="flex items-center justify-between p-3 rounded-xl bg-bgPrimary border border-borderColor">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDiffResult(null)}
              className="p-1.5 rounded-lg hover:bg-white/10 text-textMuted hover:text-textPrimary transition-colors"
              title="返回常规视图"
            >
              <i className="fa-solid fa-arrow-left"></i>
            </button>
            <div>
              <h3 className="font-bold text-textPrimary flex items-center gap-2">
                配置差异对比与按需合并
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  云端 v{diffResult.version}
                </span>
              </h3>
              <p className="text-xs text-textMuted mt-0.5">
                勾选您需要取回到本地的条目，未勾选的条目将维持本地原状不变。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCompare}
            disabled={isOneyesSyncing}
            className="px-2.5 py-1.5 rounded-lg border border-borderColor bg-white/5 hover:bg-white/10 text-xs text-textSecondary flex items-center gap-1.5 transition-colors"
          >
            <i className="fa-solid fa-arrows-rotate"></i> 重新对比
          </button>
        </div>

        {/* 统计与快捷勾选栏 */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-bgPrimary/60 border border-borderColor/60 text-xs">
          <div className="flex items-center gap-2.5 text-textSecondary">
            <span>新增: <strong className="text-emerald-400">{diffResult.summary.remoteNewCount}</strong></span>
            <span>变更: <strong className="text-amber-400">{diffResult.summary.modifiedCount}</strong></span>
            <span>一致: <strong className="text-textMuted">{diffResult.summary.identicalCount}</strong></span>
            <span>本地独有: <strong className="text-blue-400">{diffResult.summary.localOnlyCount}</strong></span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={selectAllDifferences}
              className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-textSecondary hover:text-textPrimary transition-colors"
            >
              全选变更项
            </button>
            <button
              type="button"
              onClick={selectAllRemote}
              className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-textSecondary hover:text-textPrimary transition-colors"
            >
              全选云端
            </button>
            <button
              type="button"
              onClick={clearAllSelected}
              className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-textMuted hover:text-textPrimary transition-colors"
            >
              清空
            </button>
          </div>
        </div>

        {/* 账户列表 Diff 卡片 */}
        <div className="flex flex-col gap-2.5 max-h-[46vh] overflow-y-auto pr-1">
          <div className="text-xs font-semibold text-textSecondary uppercase tracking-wider flex items-center justify-between px-1">
            <span>存储账户条目 ({diffResult.accounts.length})</span>
            <span className="text-[11px] text-textMuted">已选 {selectedAccountKeys.size} 项</span>
          </div>

          {diffResult.accounts.map(item => {
            const isSelected = selectedAccountKeys.has(item.key);
            const isExpanded = expandedKeys.has(item.key);
            const canSelect = !!item.remote;

            return (
              <div 
                key={item.key}
                className={`rounded-xl border transition-all ${
                  isSelected 
                    ? 'bg-emerald-500/[0.04] border-emerald-500/40 shadow-sm' 
                    : 'bg-bgPrimary border-borderColor/80 hover:border-borderColor'
                }`}
              >
                {/* 头部摘要行 */}
                <div className="p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={!canSelect}
                      onChange={() => toggleSelectAccount(item.key)}
                      className="w-4 h-4 rounded border-borderColor text-emerald-600 focus:ring-emerald-500 bg-bgSecondary cursor-pointer disabled:opacity-30"
                    />
                    <div className="flex flex-col min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-textPrimary truncate">{item.title}</span>
                        {renderStatusBadge(item.status)}
                        <span className="text-[11px] px-1.5 py-0.2 rounded bg-white/5 text-textMuted font-mono">
                          {item.remote?.type || item.local?.type || 'WEBDAV'}
                        </span>
                      </div>
                      <div className="text-xs text-textMuted truncate mt-0.5">
                        {item.remote?.webDavUrl || item.remote?.endpoint || item.local?.webDavUrl || item.local?.endpoint || '无地址'}
                      </div>
                    </div>
                  </div>

                  {item.status === 'MODIFIED' && (
                    <button
                      type="button"
                      onClick={() => toggleExpand(item.key)}
                      className="px-2 py-1 rounded text-xs text-amber-400/90 hover:text-amber-300 hover:bg-amber-500/10 transition-colors flex items-center gap-1"
                    >
                      <span>{item.changes.length} 项差异</span>
                      <i className={`fa-solid fa-chevron-${isExpanded ? 'up' : 'down'} text-[10px]`}></i>
                    </button>
                  )}
                </div>

                {/* 展开的修改明细列表 */}
                {isExpanded && item.changes && item.changes.length > 0 && (
                  <div className="px-3 pb-3 pt-1 border-t border-borderColor/50 bg-black/15 text-xs">
                    <div className="grid grid-cols-12 font-semibold text-textMuted pb-1.5 mb-1.5 border-b border-white/5">
                      <span className="col-span-3">属性字段</span>
                      <span className="col-span-4 text-red-400/80">本地当前值</span>
                      <span className="col-span-1 text-center">→</span>
                      <span className="col-span-4 text-emerald-400">云端新值</span>
                    </div>
                    {item.changes.map(ch => (
                      <div key={ch.field} className="grid grid-cols-12 py-1 items-center border-b border-white/5 last:border-b-0">
                        <span className="col-span-3 text-textSecondary font-medium">{ch.label}</span>
                        <span className="col-span-4 text-textMuted truncate font-mono" title={ch.isSecret ? '******' : String(ch.localVal)}>
                          {ch.isSecret ? '******' : (String(ch.localVal) || '<空>')}
                        </span>
                        <span className="col-span-1 text-center text-textMuted text-[10px]">→</span>
                        <span className="col-span-4 text-emerald-400 font-semibold truncate font-mono" title={ch.isSecret ? '******' : String(ch.remoteVal)}>
                          {ch.isSecret ? '******' : (String(ch.remoteVal) || '<空>')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {/* AI 配置对比 */}
          {diffResult.aiConfig && (
            <div className={`rounded-xl border transition-all mt-1 ${
              syncAiChecked 
                ? 'bg-indigo-500/[0.04] border-indigo-500/40 shadow-sm' 
                : 'bg-bgPrimary border-borderColor/80'
            }`}>
              <div className="p-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <input
                    type="checkbox"
                    checked={syncAiChecked}
                    disabled={!diffResult.aiConfig.remote}
                    onChange={() => setSyncAiChecked(!syncAiChecked)}
                    className="w-4 h-4 rounded border-borderColor text-indigo-600 focus:ring-indigo-500 bg-bgSecondary cursor-pointer disabled:opacity-30"
                  />
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-textPrimary">AI 语音总结与大模型接口</span>
                      {renderStatusBadge(diffResult.aiConfig.status)}
                    </div>
                    <div className="text-xs text-textMuted mt-0.5">
                      协议: {diffResult.aiConfig.remote?.provider || diffResult.aiConfig.local?.provider || '未配置'}
                    </div>
                  </div>
                </div>

                {diffResult.aiConfig.status === 'MODIFIED' && (
                  <button
                    type="button"
                    onClick={() => toggleExpand('ai_config')}
                    className="px-2 py-1 rounded text-xs text-amber-400/90 hover:text-amber-300 hover:bg-amber-500/10 transition-colors flex items-center gap-1"
                  >
                    <span>{diffResult.aiConfig.changes.length} 项差异</span>
                    <i className={`fa-solid fa-chevron-${expandedKeys.has('ai_config') ? 'up' : 'down'} text-[10px]`}></i>
                  </button>
                )}
              </div>

              {expandedKeys.has('ai_config') && diffResult.aiConfig.changes && (
                <div className="px-3 pb-3 pt-1 border-t border-borderColor/50 bg-black/15 text-xs">
                  {diffResult.aiConfig.changes.map(ch => (
                    <div key={ch.field} className="grid grid-cols-12 py-1 items-center border-b border-white/5 last:border-b-0">
                      <span className="col-span-3 text-textSecondary font-medium">{ch.label}</span>
                      <span className="col-span-4 text-textMuted truncate font-mono">
                        {ch.isSecret ? '******' : (String(ch.localVal) || '<空>')}
                      </span>
                      <span className="col-span-1 text-center text-textMuted text-[10px]">→</span>
                      <span className="col-span-4 text-indigo-400 font-semibold truncate font-mono">
                        {ch.isSecret ? '******' : (String(ch.remoteVal) || '<空>')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center gap-2 pt-2 border-t border-borderColor">
          <button
            type="button"
            onClick={handleApplySelected}
            disabled={selectedCount === 0}
            className="flex-1 py-2.5 rounded-lg text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <i className="fa-solid fa-check-double"></i>
            应用所选至本地 (已选 {selectedCount} 项)
          </button>
          <button
            type="button"
            onClick={() => setDiffResult(null)}
            className="px-4 py-2.5 rounded-lg border border-borderColor bg-bgPrimary hover:bg-white/5 text-xs text-textSecondary hover:text-textPrimary transition-colors"
          >
            取消
          </button>
        </div>
      </div>
    );
  }

  // --- 常规主视图 ---
  return (
    <div className="flex flex-col gap-4 animate-fade-in">
      <div className="flex items-center gap-3 p-3.5 rounded-xl bg-bgPrimary border border-borderColor">
        <div className="w-12 h-12 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center text-white text-xl shadow-md shadow-emerald-500/20">
          <i className="fa-solid fa-cloud-arrow-up"></i>
        </div>
        <div className="flex flex-col">
          <h3 className="text-sm font-bold text-textPrimary flex items-center gap-2">
            OneYes 配置中心 (66:8890)
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              E2EE 零知识加密
            </span>
          </h3>
          <p className="text-xs text-textMuted mt-0.5">
            多端配置双向智能同步，支持直观对比云端与本地差异、按需挑选条目合并。
          </p>
        </div>
      </div>

      {oneyesStored.lastSyncTime > 0 && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-400">
          <i className="fa-solid fa-clock-rotate-left"></i>
          <span>上次同步：{new Date(oneyesStored.lastSyncTime).toLocaleString()} (云端版本: v{oneyesStored.lastSyncVersion})</span>
        </div>
      )}

      {/* Server URL */}
      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-semibold text-textSecondary uppercase tracking-wider flex items-center gap-1.5">
          <i className="fa-solid fa-network-wired text-emerald-400"></i> 服务地址 (OneYes URL)
        </label>
        <input 
          type="text" 
          value={oneyesServerUrl} 
          onChange={e => setOneyesServerUrl(e.target.value)} 
          disabled={isOneyesSyncing}
          placeholder="http://192.168.10.66:8890" 
          className="bg-bgPrimary border border-borderColor rounded-lg px-3 py-2 text-sm text-textPrimary focus:outline-none focus:border-emerald-500"
        />
      </div>

      {/* Email */}
      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-semibold text-textSecondary uppercase tracking-wider flex items-center gap-1.5">
          <i className="fa-solid fa-envelope text-emerald-400"></i> 账号邮箱
        </label>
        <input 
          type="email" 
          value={oneyesEmail} 
          onChange={e => setOneyesEmail(e.target.value)} 
          disabled={isOneyesSyncing}
          placeholder="your_email@example.com" 
          className="bg-bgPrimary border border-borderColor rounded-lg px-3 py-2 text-sm text-textPrimary focus:outline-none focus:border-emerald-500"
        />
      </div>

      {/* Password */}
      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-semibold text-textSecondary uppercase tracking-wider flex items-center gap-1.5">
          <i className="fa-solid fa-lock text-emerald-400"></i> 加密密码 / 密钥
        </label>
        <div className="relative">
          <input 
            type={oneyesShowPwd ? 'text' : 'password'} 
            value={oneyesPassword} 
            onChange={e => setOneyesPassword(e.target.value)} 
            disabled={isOneyesSyncing}
            placeholder="输入 OneYes 密码" 
            className="w-full bg-bgPrimary border border-borderColor rounded-lg px-3 py-2 text-sm text-textPrimary focus:outline-none focus:border-emerald-500 pr-10"
          />
          <button
            type="button"
            onClick={() => setOneyesShowPwd(!oneyesShowPwd)}
            className="absolute right-3 top-2.5 text-textMuted hover:text-textPrimary"
          >
            <i className={`fa-solid ${oneyesShowPwd ? 'fa-eye-slash' : 'fa-eye'}`}></i>
          </button>
        </div>
      </div>

      {/* Remember password */}
      <label className="flex items-center gap-2 text-xs text-textSecondary cursor-pointer select-none">
        <input 
          type="checkbox" 
          checked={oneyesRememberPwd} 
          onChange={e => setOneyesRememberPwd(e.target.checked)} 
          disabled={isOneyesSyncing}
          className="rounded border-borderColor text-emerald-600 focus:ring-emerald-500 bg-bgPrimary"
        />
        记住密码以便后续快速同步
      </label>

      {/* Status Message */}
      {oneyesMsg && (
        <div className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
          oneyesStatus === 'error'
            ? 'bg-red-500/10 text-red-400 border border-red-500/20'
            : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
        }`}>
          <i className={`fa-solid ${oneyesStatus === 'error' ? 'fa-triangle-exclamation' : 'fa-circle-check'}`}></i>
          <span>{oneyesMsg}</span>
        </div>
      )}

      {/* Loading Indicator */}
      {isOneyesSyncing && (
        <div className="flex items-center justify-center gap-2 py-2 text-xs text-emerald-400">
          <i className="fa-solid fa-spinner fa-spin"></i>
          <span>{oneyesLoadingText}</span>
        </div>
      )}

      {/* 核心操作按钮组 */}
      <div className="flex flex-col gap-2">
        {/* 对比云端配置 (按需取条目) - 重点推荐 */}
        <button
          type="button"
          onClick={handleCompare}
          disabled={isOneyesSyncing}
          className="w-full py-2.5 rounded-lg text-sm font-bold text-white bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 transition-all shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <i className="fa-solid fa-code-compare"></i>
          对比云端配置 (按需取条目)
        </button>

        {/* 一键全量同步合并 */}
        <button
          type="button"
          onClick={handleOneYesSync}
          disabled={isOneyesSyncing}
          className="w-full py-2 rounded-lg text-xs font-semibold text-textSecondary bg-white/5 hover:bg-white/10 hover:text-textPrimary border border-borderColor transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <i className="fa-solid fa-arrows-rotate"></i>
          一键全量同步合并
        </button>
      </div>

      {/* Secondary Action Buttons */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={handleOneYesPull}
          disabled={isOneyesSyncing}
          className="py-2 px-3 rounded-lg border border-borderColor bg-bgPrimary hover:bg-white/5 text-xs text-textSecondary hover:text-textPrimary transition-colors disabled:opacity-50"
        >
          <i className="fa-solid fa-cloud-arrow-down mr-1.5"></i>
          全量覆盖拉取
        </button>
        <button
          type="button"
          onClick={handleOneYesPush}
          disabled={isOneyesSyncing}
          className="py-2 px-3 rounded-lg border border-borderColor bg-bgPrimary hover:bg-white/5 text-xs text-textSecondary hover:text-textPrimary transition-colors disabled:opacity-50"
        >
          <i className="fa-solid fa-cloud-arrow-up mr-1.5"></i>
          上传本地覆盖
        </button>
      </div>

      {/* Register Action */}
      <button
        type="button"
        onClick={handleOneYesRegister}
        disabled={isOneyesSyncing}
        className="text-xs text-emerald-400/90 hover:text-emerald-300 transition-colors text-center py-1"
      >
        无账号？使用此邮箱与密码直接注册
      </button>
    </div>
  );
}
