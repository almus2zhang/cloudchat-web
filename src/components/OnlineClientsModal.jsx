import React, { useState, useEffect, useRef } from 'react';

export default function OnlineClientsModal({
  isOpen,
  onClose,
  onlineClients = [],
  myDeviceId,
  isStreaming,
  allowRemoteCamera,
  onToggleAllowRemote,
  onStartMyStream,
  onStopMyStream,
  onWatchClient,
  onWakeAndWatchClient,
  onRefreshPresence
}) {
  if (!isOpen) return null;

  const platformBadge = (platform) => {
    switch ((platform || '').toLowerCase()) {
      case 'android':
        return { icon: 'fa-mobile-screen-button', label: 'Android', cls: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' };
      case 'desktop':
        return { icon: 'fa-desktop', label: '桌面端', cls: 'text-blue-400 bg-blue-500/10 border-blue-500/30' };
      default:
        return { icon: 'fa-globe', label: 'Web', cls: 'text-indigo-400 bg-indigo-500/10 border-indigo-500/30' };
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in" onClick={onClose}>
      <div
        className="bg-bgSecondary border border-borderColor rounded-2xl shadow-2xl w-full max-w-lg max-h-[82vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-borderColor flex items-center justify-between bg-bgPrimary/40">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
            <h3 className="text-base font-bold text-textPrimary">
              在线客户端 ({onlineClients.length})
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {onRefreshPresence && (
              <button
                type="button"
                onClick={onRefreshPresence}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-textSecondary hover:text-textPrimary hover:bg-white/5 transition-colors"
                title="刷新在线列表"
              >
                <i className="fa-solid fa-rotate text-xs"></i>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-textSecondary hover:text-textPrimary hover:bg-white/5 transition-colors"
            >
              <i className="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Local Control Bar */}
        <div className="px-5 py-3 bg-bgPrimary/30 border-b border-borderColor/60 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-textSecondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={!!allowRemoteCamera}
              onChange={(e) => onToggleAllowRemote && onToggleAllowRemote(e.target.checked)}
              className="rounded border-borderColor bg-transparent text-accentColor w-3.5 h-3.5 cursor-pointer accent-accentColor"
            />
            <span>允许其他在线设备远程打开我的摄像头</span>
          </label>

          {isStreaming ? (
            <button
              type="button"
              onClick={() => { onStopMyStream && onStopMyStream(); }}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-500/15 text-red-400 border border-red-500/30 hover:bg-red-500/25 transition-all flex items-center gap-1.5"
            >
              <i className="fa-solid fa-stop"></i>
              <span>停止本机推流</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => { onClose(); onStartMyStream && onStartMyStream(); }}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-accentColor text-white hover:bg-accentHover transition-all flex items-center gap-1.5 shadow-sm"
            >
              <i className="fa-solid fa-video"></i>
              <span>共享本机摄像头 / 视频</span>
            </button>
          )}
        </div>

        {/* Client List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {onlineClients.length === 0 ? (
            <div className="py-10 text-center text-textMuted text-xs space-y-2">
              <i className="fa-solid fa-users-slash text-2xl opacity-40 block"></i>
              <p>暂无检测到在线设备，请稍等心跳同步（每 15 秒刷新）</p>
            </div>
          ) : (
            onlineClients.map((client) => {
              const isMe = client.deviceId === myDeviceId;
              const badge = platformBadge(client.platform);
              const agoSec = Math.max(0, Math.round((Date.now() - (client.lastSeen || Date.now())) / 1000));
              const isLive = !!client.isStreaming && !!client.streamPath;

              return (
                <div
                  key={client.deviceId}
                  className={`p-3.5 rounded-xl border transition-all flex items-center justify-between gap-3 ${
                    isMe
                      ? 'bg-accentColor/10 border-accentColor/30'
                      : 'bg-bgPrimary/50 border-borderColor/60 hover:border-borderColor'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="relative shrink-0">
                      <div className="w-10 h-10 rounded-xl bg-bgSecondary border border-borderColor flex items-center justify-center text-textPrimary font-bold text-sm">
                        {(client.username || 'U').charAt(0).toUpperCase()}
                      </div>
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-bgSecondary ${
                          isLive ? 'bg-red-500 animate-pulse' : 'bg-emerald-400'
                        }`}
                      ></span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-textPrimary truncate">
                          {client.username || '未命名设备'}
                        </span>
                        {isMe && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-accentColor/20 text-accentColor border border-accentColor/30 font-medium">
                            本机
                          </span>
                        )}
                        <span className={`text-[10px] px-1.5 py-0.5 rounded border flex items-center gap-1 ${badge.cls}`}>
                          <i className={`fa-solid ${badge.icon} text-[9px]`}></i>
                          {badge.label}
                        </span>
                        {isLive && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-400 border border-red-500/30 font-semibold flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-ping"></span>
                            {client.streamType === 'file' ? '视频推流中' : '摄像头直播中'}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-textMuted truncate mt-0.5 font-mono">
                        {client.deviceId} · {agoSec <= 5 ? '刚刚活跃' : `${agoSec}秒前活跃`}
                      </p>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="shrink-0 flex items-center gap-2">
                    {!isMe && isLive && (
                      <button
                        type="button"
                        onClick={() => onWatchClient && onWatchClient(client)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-all flex items-center gap-1.5 shadow-sm"
                      >
                        <i className="fa-solid fa-eye"></i>
                        <span>观看</span>
                      </button>
                    )}

                    {!isMe && !isLive && (
                      <button
                        type="button"
                        onClick={() => onWakeAndWatchClient && onWakeAndWatchClient(client)}
                        disabled={client.allowRemoteCamera === false}
                        title={client.allowRemoteCamera === false ? '对方已关闭远程唤醒摄像头权限' : '向对方发送指令打开摄像头并实时观看'}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 ${
                          client.allowRemoteCamera === false
                            ? 'bg-white/5 text-textMuted border border-borderColor/50 cursor-not-allowed opacity-60'
                            : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm'
                        }`}
                      >
                        <i className="fa-solid fa-video"></i>
                        <span>打开摄像头</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
