import React from 'react';
import { getInitialAvatar } from '../utils/avatar';
import logoImg from '../assets/icon.png';

export default function Sidebar({ 
  isOpen, 
  onClose,
  profiles,
  activeProfileId,
  currentProfile,
  onSwitchProfile,
  activeCategory,
  onSwitchCategory,
  onOpenSettings,
  onSync,
  isSyncing,
  messages = [],
  isPrivacyMode = false,
  diaryCount = 0,
  statusText,
  statusDotClass,
  resolveAvatarUrl,
  onOpenDebugLogs,
  onOpenGuide
}) {
  const [avatarUrl, setAvatarUrl] = React.useState(null);

  const allVisibleCount = React.useMemo(() => {
    if (!Array.isArray(messages)) return 0;
    return messages.filter(m => {
      if (m.isDeleted || String(m.isDeleted) === 'true') return false;
      if (m.folderId) return false;
      if (!isPrivacyMode && m.isHidden) return false;
      return true;
    }).length;
  }, [messages, isPrivacyMode]);

  React.useEffect(() => {
    const raw = currentProfile?.avatar;
    const localBackup = currentProfile?.avatarDataUrl || null;
    if (!raw) {
      setAvatarUrl(localBackup);
      return;
    }
    if (raw.startsWith('data:') || raw.startsWith('https://') || raw.startsWith('http://')) {
      setAvatarUrl(raw);
    } else if (resolveAvatarUrl) {
      let cancelled = false;
      setAvatarUrl(prev => (localBackup ? localBackup : null));
      resolveAvatarUrl(raw).then(url => {
        if (!cancelled && url) setAvatarUrl(url);
      });
      return () => { cancelled = true; };
    }
  }, [currentProfile?.id, currentProfile?.avatar, currentProfile?.avatarDataUrl, statusDotClass, resolveAvatarUrl]);

  return (
    <>
      {/* Background Overlay when sidebar is open in drawer mode */}
      {isOpen && (
        <div 
          className="fixed inset-0 bg-black/60 z-30 lg:hidden"
          onClick={onClose}
        />
      )}

      {/* Sidebar Drawer */}
      <aside 
        className={`fixed top-0 bottom-0 left-0 w-72 bg-bgSecondary border-r border-borderColor flex flex-col z-40 lg:z-10 lg:static transform ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        } lg:translate-x-0 transition-transform duration-200 ease-out`}
      >
        {/* Header / Logo */}
        <div className="h-14 border-b border-borderColor flex items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <img src={logoImg} alt="CloudChat Logo" className="w-6 h-6 rounded-md object-contain" />
            <h1 className="font-bold text-textPrimary tracking-tight text-base">CloudChat</h1>
          </div>
          <button 
            onClick={onOpenSettings}
            className="text-textSecondary hover:text-accentColor transition-colors p-1"
            title="Storage Settings"
          >
            <i className="fa-solid fa-server text-sm"></i>
          </button>
        </div>

        {/* Sync Status Info */}
        <div className="p-3 border-b border-borderColor bg-bgPrimary/20 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass || 'bg-red-500'}`} />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-textMuted font-medium uppercase tracking-wider truncate">
                {currentProfile ? currentProfile.name : '未选择配置方案'}
              </p>
              <p className="text-xs text-textSecondary truncate">{statusText || '未连接'}</p>
            </div>
          </div>
          {onOpenDebugLogs && (
            <button
              onClick={onOpenDebugLogs}
              className="px-2 py-1 text-[11px] font-semibold bg-accentColor/10 text-accentColor border border-accentColor/30 hover:bg-accentColor/20 rounded-md transition-all shrink-0 flex items-center gap-1 cursor-pointer"
              title="查看同步与网络调试日志"
            >
              <i className="fa-solid fa-bug text-[10px]"></i>
              <span>日志</span>
            </button>
          )}
        </div>

        {/* Main Section Navigation Items */}
        <div className="flex-1 overflow-y-auto py-2">
          <ul className="flex flex-col">
            {/* 配置名列表 (Replaces 全部消息) */}
            {Array.isArray(profiles) && profiles.length > 0 ? (
              profiles.map(p => {
                const isCurrent = p.id === activeProfileId;
                const displayName = p.name || p.username || '未命名配置';
                return (
                  <li 
                    key={p.id}
                    onClick={() => {
                      if (onSwitchProfile) onSwitchProfile(p.id);
                      if (onSwitchCategory) onSwitchCategory('all');
                      onClose();
                    }}
                    className={`flex items-center justify-between px-4 py-2.5 text-xs font-medium cursor-pointer transition-all ${
                      isCurrent && activeCategory === 'all'
                        ? 'bg-accentColor/10 text-accentColor border-l-2 border-accentColor font-semibold' 
                        : isCurrent
                          ? 'bg-white/5 text-textPrimary border-l-2 border-accentColor/50 font-medium'
                          : 'text-textSecondary hover:bg-white/5 border-l-2 border-transparent'
                    }`}
                    title={`切换到配置: ${displayName}`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                      <i className={`fa-solid fa-server text-sm shrink-0 ${isCurrent ? 'text-accentColor' : 'text-textMuted'}`}></i>
                      <span className="truncate">{displayName}</span>
                    </span>
                    {isCurrent && (
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                        activeCategory === 'all' ? 'bg-accentColor/20 text-accentColor' : 'bg-borderColor/50 text-textMuted'
                      }`}>
                        {allVisibleCount}
                      </span>
                    )}
                  </li>
                );
              })
            ) : (
              <li 
                onClick={() => { onSwitchCategory('all'); onClose(); }}
                className={`flex items-center justify-between px-4 py-2.5 text-xs font-medium cursor-pointer transition-all ${
                  activeCategory === 'all' 
                    ? 'bg-accentColor/10 text-accentColor border-l-2 border-accentColor font-semibold' 
                    : 'text-textSecondary hover:bg-white/5 border-l-2 border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <i className="fa-solid fa-layer-group text-sm"></i> 全部消息
                </span>
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                  activeCategory === 'all' ? 'bg-accentColor/20 text-accentColor' : 'bg-borderColor/50 text-textMuted'
                }`}>
                  {allVisibleCount}
                </span>
              </li>
            )}

            {/* 日记 (Diary) tab */}
            <li 
              onClick={() => { onSwitchCategory('diary'); onClose(); }}
              className={`flex items-center justify-between px-4 py-2.5 text-xs font-medium cursor-pointer transition-all ${
                activeCategory === 'diary' 
                  ? 'bg-accentColor/10 text-accentColor border-l-2 border-accentColor font-semibold' 
                  : 'text-textSecondary hover:bg-white/5 border-l-2 border-transparent'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <i className="fa-solid fa-book-bookmark text-sm"></i> 日记
              </span>
              <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                activeCategory === 'diary' ? 'bg-accentColor/20 text-accentColor' : 'bg-borderColor/50 text-textMuted'
              }`}>
                {diaryCount}
              </span>
            </li>

            {/* 说明 (Guide) tab */}
            <li 
              onClick={() => { onOpenGuide && onOpenGuide(); onClose(); }}
              className="flex items-center justify-between px-4 py-2.5 text-xs font-medium text-textSecondary hover:bg-white/5 border-l-2 border-transparent cursor-pointer transition-all"
            >
              <span className="flex items-center gap-2.5">
                <i className="fa-solid fa-circle-question text-sm text-accentColor"></i> 说明
              </span>
              <span className="text-[10px] font-medium text-accentColor bg-accentColor/10 px-2 py-0.5 rounded-full">
                指南
              </span>
            </li>
          </ul>
        </div>

        {/* Profile Card & Sync Button */}
        <div className="p-3 border-t border-borderColor flex items-center justify-between gap-3 bg-bgPrimary/10">
          <div className="flex items-center gap-2 min-w-0">
            <img 
              src={avatarUrl || getInitialAvatar(currentProfile?.username || 'User')} 
              alt="Avatar"
              className="w-9 h-9 rounded-xl object-cover border border-borderColor bg-bgPrimary shrink-0 shadow-sm"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-textPrimary truncate">
                {currentProfile ? currentProfile.username : '访客'}
              </p>
              <p className="text-[10px] text-textMuted truncate">当前用户</p>
            </div>
          </div>
          <button 
            onClick={onSync}
            disabled={isSyncing}
            className={`w-8 h-8 rounded border border-borderColor flex items-center justify-center text-textSecondary hover:text-accentColor hover:border-accentColor/30 transition-all ${
              isSyncing ? 'animate-spin' : ''
            }`}
            title="立即手动同步"
          >
            <i className="fa-solid fa-rotate text-sm"></i>
          </button>
        </div>

      </aside>
    </>
  );
}
