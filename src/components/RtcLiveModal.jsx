import React, { useState, useEffect, useRef } from 'react';
import {
  getRtcConfig,
  saveRtcConfig,
  buildStreamPath,
  startWhipPublish,
  startWhepPlay
} from '../services/rtcService';

export default function RtcLiveModal({
  isOpen,
  onClose,
  mode = 'publish', // 'publish' | 'watch'
  initialSourceType = 'camera', // 'camera' | 'file'
  autoStart = false,
  targetClient = null, // watch mode target { deviceId, username, streamPath, isStreaming }
  currentProfile,
  myDeviceId,
  onPublishingStateChange // (isStreaming, streamPath, streamType) => void
}) {
  const [sourceType, setSourceType] = useState(initialSourceType);
  const [cameras, setCameras] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [micEnabled, setMicEnabled] = useState(true);
  const [loopVideo, setLoopVideo] = useState(true);
  const [selectedVideoFile, setSelectedVideoFile] = useState(null);
  const [videoFileUrl, setVideoFileUrl] = useState(null);

  const [status, setStatus] = useState('idle'); // 'idle' | 'connecting' | 'live' | 'waiting' | 'error'
  const [statusMsg, setStatusMsg] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [rtcConfig, setRtcConfig] = useState(() => getRtcConfig());

  const videoRef = useRef(null);
  const sourceVideoRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const rtcSessionRef = useRef(null);
  const watchRetryTimerRef = useRef(null);

  useEffect(() => {
    setSourceType(initialSourceType);
  }, [initialSourceType]);

  // Enumerate cameras when publishing
  useEffect(() => {
    if (!isOpen || mode !== 'publish') return;
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then((devices) => {
      const videoInputs = devices.filter((d) => d.kind === 'videoinput');
      setCameras(videoInputs);
      if (videoInputs.length > 0 && !selectedCameraId) {
        setSelectedCameraId(videoInputs[0].deviceId);
      }
    }).catch(() => {});
  }, [isOpen, mode]);

  // Auto-start when opened via remote camera command or watch mode
  useEffect(() => {
    if (!isOpen) return;
    setRtcConfig(getRtcConfig());

    if (mode === 'watch' && targetClient) {
      startWatchingTarget(targetClient);
    } else if (mode === 'publish' && autoStart) {
      startPublishingCamera();
    }

    return () => {
      cleanupAll();
    };
  }, [isOpen, mode, targetClient?.deviceId, targetClient?.streamPath, autoStart]);

  const cleanupAll = async () => {
    if (watchRetryTimerRef.current) {
      clearTimeout(watchRetryTimerRef.current);
      watchRetryTimerRef.current = null;
    }
    if (rtcSessionRef.current) {
      const sess = rtcSessionRef.current;
      rtcSessionRef.current = null;
      await sess.stop().catch(() => {});
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      mediaStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (sourceVideoRef.current) {
      try { sourceVideoRef.current.pause(); } catch (_) {}
    }
    if (mode === 'publish' && onPublishingStateChange) {
      onPublishingStateChange(false, '', '');
    }
    setStatus('idle');
    setStatusMsg('');
  };

  const handleClose = async () => {
    await cleanupAll();
    if (videoFileUrl) {
      URL.revokeObjectURL(videoFileUrl);
      setVideoFileUrl(null);
    }
    onClose();
  };

  const startPublishingCamera = async (overrideCameraId) => {
    await cleanupAll();
    setStatus('connecting');
    setStatusMsg('正在请求摄像头权限并连接媒体服务器...');
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('当前环境不支持摄像头采集（需 HTTPS 安全上下文）');
      }
      const camId = overrideCameraId || selectedCameraId;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: camId ? { deviceId: { exact: camId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: micEnabled
      });
      mediaStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      // Refresh camera labels after permission granted
      navigator.mediaDevices.enumerateDevices().then((devices) => {
        const videoInputs = devices.filter((d) => d.kind === 'videoinput');
        setCameras(videoInputs);
      }).catch(() => {});

      const streamPath = buildStreamPath(currentProfile, myDeviceId);
      const session = await startWhipPublish({
        stream,
        streamPath,
        rtcConfig,
        onStateChange: (state) => {
          if (state === 'connected') {
            setStatus('live');
            setStatusMsg(`正在直播推流 (${streamPath})`);
          } else if (state === 'failed' || state === 'disconnected') {
            setStatus('error');
            setStatusMsg(`WebRTC 连接状态: ${state}`);
          }
        }
      });
      rtcSessionRef.current = session;
      setStatus('live');
      setStatusMsg(`摄像头推流中 · ${streamPath}`);
      if (onPublishingStateChange) {
        onPublishingStateChange(true, streamPath, 'camera');
      }
    } catch (err) {
      await cleanupAll();
      setStatus('error');
      setStatusMsg(err?.message || '开启摄像头推流失败');
    }
  };

  const handleVideoFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (videoFileUrl) URL.revokeObjectURL(videoFileUrl);
    const url = URL.createObjectURL(file);
    setSelectedVideoFile(file);
    setVideoFileUrl(url);
  };

  const startPublishingFile = async () => {
    if (!videoFileUrl || !sourceVideoRef.current) {
      setStatus('error');
      setStatusMsg('请先选择一个本地视频文件');
      return;
    }
    await cleanupAll();
    setStatus('connecting');
    setStatusMsg('正在加载视频并建立 WebRTC 推流...');
    try {
      const vid = sourceVideoRef.current;
      vid.src = videoFileUrl;
      vid.loop = loopVideo;
      vid.muted = false;
      await vid.play();

      const captureFn = vid.captureStream || vid.mozCaptureStream;
      if (typeof captureFn !== 'function') {
        throw new Error('当前浏览器/WebView 不支持视频 captureStream() 推流');
      }
      const stream = captureFn.call(vid);
      if (!stream || stream.getTracks().length === 0) {
        throw new Error('无法从视频文件获取音视频轨道');
      }
      mediaStreamRef.current = stream;

      const streamPath = buildStreamPath(currentProfile, myDeviceId);
      const session = await startWhipPublish({
        stream,
        streamPath,
        rtcConfig,
        onStateChange: (state) => {
          if (state === 'connected') {
            setStatus('live');
            setStatusMsg(`视频推流中 · ${selectedVideoFile?.name || streamPath}`);
          } else if (state === 'failed') {
            setStatus('error');
            setStatusMsg('推流连接中断');
          }
        }
      });
      rtcSessionRef.current = session;
      setStatus('live');
      setStatusMsg(`视频文件推流中 · ${selectedVideoFile?.name || streamPath}`);
      if (onPublishingStateChange) {
        onPublishingStateChange(true, streamPath, 'file');
      }
    } catch (err) {
      await cleanupAll();
      setStatus('error');
      setStatusMsg(err?.message || '视频文件推流失败');
    }
  };

  const startWatchingTarget = async (target, attempt = 0) => {
    if (!target) return;
    const streamPath = target.streamPath || buildStreamPath(currentProfile, target.deviceId);
    if (attempt === 0) {
      setStatus('connecting');
      setStatusMsg(target.isStreaming ? `正在连接 ${target.username || target.deviceId} 的画面...` : `已发送唤醒指令，等待 ${target.username || target.deviceId} 打开摄像头...`);
    }

    try {
      const session = await startWhepPlay({
        streamPath,
        rtcConfig,
        onStream: (remoteStream) => {
          if (videoRef.current) {
            videoRef.current.srcObject = remoteStream;
            videoRef.current.play().catch(() => {});
          }
        },
        onStateChange: (state) => {
          if (state === 'connected') {
            setStatus('live');
            setStatusMsg(`正在实时观看 · ${target.username || target.deviceId}`);
          } else if (state === 'failed' || state === 'closed') {
            setStatus('error');
            setStatusMsg('对方已停止推流或连接已断开');
          }
        }
      });
      rtcSessionRef.current = session;
      setStatus('live');
      setStatusMsg(`正在实时观看 · ${target.username || target.deviceId}`);
    } catch (err) {
      const msg = err?.message || '';
      // 如果对方刚被远程唤醒（404 尚未推流就绪），每 2 秒自动重试最多 15 次（30秒）
      if (msg.includes('404') && attempt < 15) {
        setStatus('waiting');
        setStatusMsg(`等待对方摄像头就绪中... (${attempt + 1}/15)`);
        watchRetryTimerRef.current = setTimeout(() => {
          startWatchingTarget(target, attempt + 1);
        }, 2000);
      } else {
        setStatus('error');
        setStatusMsg(msg || '拉流观看失败');
      }
    }
  };

  const handleToggleMic = () => {
    const next = !micEnabled;
    setMicEnabled(next);
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = next;
      });
    }
  };

  const handleSaveSettings = () => {
    const saved = saveRtcConfig(rtcConfig);
    setRtcConfig(saved);
    setShowSettings(false);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-fade-in">
      <div className="bg-bgSecondary border border-borderColor rounded-2xl shadow-2xl w-full max-w-2xl flex flex-col overflow-hidden max-h-[90vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-borderColor flex items-center justify-between bg-bgPrimary/50">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                status === 'live'
                  ? 'bg-red-500 animate-pulse'
                  : status === 'connecting' || status === 'waiting'
                  ? 'bg-amber-400 animate-pulse'
                  : status === 'error'
                  ? 'bg-red-400'
                  : 'bg-textMuted'
              }`}
            ></span>
            <h3 className="text-sm font-bold text-textPrimary truncate">
              {mode === 'watch'
                ? `观看画面 · ${targetClient?.username || targetClient?.deviceId || ''}`
                : '实时音视频推送 (WebRTC)'}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowSettings(!showSettings)}
              className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs transition-colors ${
                showSettings ? 'bg-accentColor/20 text-accentColor' : 'text-textSecondary hover:text-textPrimary hover:bg-white/5'
              }`}
              title="RTC 服务器设置"
            >
              <i className="fa-solid fa-gear"></i>
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-textSecondary hover:text-textPrimary hover:bg-white/5 transition-colors"
              title="关闭并结束"
            >
              <i className="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Inline RTC Server Settings */}
        {showSettings && (
          <div className="p-4 bg-bgPrimary/80 border-b border-borderColor space-y-2.5 text-xs">
            <div className="font-semibold text-textPrimary flex items-center justify-between">
              <span>MediaMTX 服务配置</span>
              <span className="text-[10px] text-textMuted">默认已配置雨云节点</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={rtcConfig.serverUrl}
                onChange={(e) => setRtcConfig({ ...rtcConfig, serverUrl: e.target.value })}
                placeholder="https://rtc.yy.nasnas.site:55555"
                className="bg-bgSecondary border border-borderColor rounded-lg px-2.5 py-1.5 text-textPrimary focus:outline-none focus:border-accentColor sm:col-span-3"
              />
              <input
                type="text"
                value={rtcConfig.username}
                onChange={(e) => setRtcConfig({ ...rtcConfig, username: e.target.value })}
                placeholder="RTC 用户名"
                className="bg-bgSecondary border border-borderColor rounded-lg px-2.5 py-1.5 text-textPrimary focus:outline-none focus:border-accentColor"
              />
              <input
                type="password"
                value={rtcConfig.password}
                onChange={(e) => setRtcConfig({ ...rtcConfig, password: e.target.value })}
                placeholder="RTC 密码"
                className="bg-bgSecondary border border-borderColor rounded-lg px-2.5 py-1.5 text-textPrimary focus:outline-none focus:border-accentColor"
              />
              <button
                type="button"
                onClick={handleSaveSettings}
                className="px-3 py-1.5 bg-accentColor hover:bg-accentHover text-white rounded-lg font-semibold transition-colors"
              >
                保存配置
              </button>
            </div>
          </div>
        )}

        {/* Mode Tabs (Only in Publish Mode) */}
        {mode === 'publish' && (
          <div className="px-4 pt-3 flex items-center gap-2 border-b border-borderColor/50 pb-2.5">
            <button
              type="button"
              onClick={() => { cleanupAll(); setSourceType('camera'); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                sourceType === 'camera'
                  ? 'bg-accentColor text-white'
                  : 'bg-bgPrimary text-textSecondary hover:text-textPrimary border border-borderColor'
              }`}
            >
              <i className="fa-solid fa-camera"></i>
              <span>摄像头直播</span>
            </button>
            <button
              type="button"
              onClick={() => { cleanupAll(); setSourceType('file'); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                sourceType === 'file'
                  ? 'bg-accentColor text-white'
                  : 'bg-bgPrimary text-textSecondary hover:text-textPrimary border border-borderColor'
              }`}
            >
              <i className="fa-solid fa-film"></i>
              <span>视频文件推送</span>
            </button>
          </div>
        )}

        {/* Video Viewport */}
        <div className="relative bg-black flex-1 min-h-[260px] flex items-center justify-center overflow-hidden">
          {mode === 'publish' && sourceType === 'file' ? (
            <video
              ref={sourceVideoRef}
              controls
              playsInline
              className="w-full max-h-[52vh] object-contain bg-black"
            />
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted={mode === 'publish'}
              controls={mode === 'watch'}
              className="w-full max-h-[52vh] object-contain bg-black"
            />
          )}

          {status !== 'live' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 text-center p-4 pointer-events-none">
              {(status === 'connecting' || status === 'waiting') && (
                <i className="fa-solid fa-spinner fa-spin text-accentColor text-2xl mb-2"></i>
              )}
              {status === 'error' && (
                <i className="fa-solid fa-triangle-exclamation text-red-400 text-2xl mb-2"></i>
              )}
              {status === 'idle' && (
                <i className={`fa-solid ${sourceType === 'file' ? 'fa-clapperboard' : 'fa-video'} text-textMuted text-3xl mb-2`}></i>
              )}
              <p className="text-xs text-textSecondary max-w-sm">
                {statusMsg || (mode === 'publish'
                  ? (sourceType === 'file' ? '选择本地视频文件后点击“开始推送”' : '点击下方“开启摄像头推流”即可实时共享画面')
                  : '正在准备画面...')}
              </p>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="px-4 py-3 border-t border-borderColor bg-bgPrimary/50 flex flex-wrap items-center justify-between gap-2.5">
          {mode === 'publish' && sourceType === 'camera' && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                {cameras.length > 1 && (
                  <select
                    value={selectedCameraId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedCameraId(val);
                      if (status === 'live') startPublishingCamera(val);
                    }}
                    className="bg-bgSecondary border border-borderColor rounded-lg px-2.5 py-1.5 text-xs text-textPrimary max-w-[180px]"
                  >
                    {cameras.map((c, idx) => (
                      <option key={c.deviceId || idx} value={c.deviceId}>
                        {c.label || `摄像头 ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={handleToggleMic}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition-colors ${
                    micEnabled
                      ? 'bg-bgSecondary border-borderColor text-textPrimary'
                      : 'bg-red-500/15 border-red-500/30 text-red-400'
                  }`}
                >
                  <i className={`fa-solid ${micEnabled ? 'fa-microphone' : 'fa-microphone-slash'}`}></i>
                  <span>{micEnabled ? '麦克风开' : '已静音'}</span>
                </button>
              </div>

              <div className="flex items-center gap-2 ml-auto">
                {status === 'live' || status === 'connecting' ? (
                  <button
                    type="button"
                    onClick={cleanupAll}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors flex items-center gap-1.5"
                  >
                    <i className="fa-solid fa-stop"></i>
                    <span>停止推流</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => startPublishingCamera()}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors flex items-center gap-1.5"
                  >
                    <i className="fa-solid fa-play"></i>
                    <span>开启摄像头推流</span>
                  </button>
                )}
              </div>
            </>
          )}

          {mode === 'publish' && sourceType === 'file' && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <label className="px-3 py-1.5 rounded-lg text-xs font-medium bg-bgSecondary border border-borderColor hover:border-accentColor text-textPrimary cursor-pointer flex items-center gap-1.5">
                  <i className="fa-solid fa-folder-open text-accentColor"></i>
                  <span className="truncate max-w-[160px]">{selectedVideoFile ? selectedVideoFile.name : '选择视频文件'}</span>
                  <input type="file" accept="video/*" onChange={handleVideoFileChange} className="hidden" />
                </label>
                <label className="flex items-center gap-1.5 text-xs text-textSecondary cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={loopVideo}
                    onChange={(e) => {
                      setLoopVideo(e.target.checked);
                      if (sourceVideoRef.current) sourceVideoRef.current.loop = e.target.checked;
                    }}
                    className="rounded border-borderColor accent-accentColor"
                  />
                  <span>循环播放</span>
                </label>
              </div>

              <div className="flex items-center gap-2 ml-auto">
                {status === 'live' || status === 'connecting' ? (
                  <button
                    type="button"
                    onClick={cleanupAll}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors flex items-center gap-1.5"
                  >
                    <i className="fa-solid fa-stop"></i>
                    <span>停止推送</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!videoFileUrl}
                    onClick={startPublishingFile}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white transition-colors flex items-center gap-1.5"
                  >
                    <i className="fa-solid fa-tower-broadcast"></i>
                    <span>开始推送视频</span>
                  </button>
                )}
              </div>
            </>
          )}

          {mode === 'watch' && (
            <div className="w-full flex items-center justify-between text-xs">
              <span className="text-textMuted truncate">{statusMsg}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    cleanupAll().then(() => startWatchingTarget(targetClient, 0));
                  }}
                  className="px-3 py-1.5 rounded-lg bg-bgSecondary border border-borderColor hover:border-accentColor text-textPrimary font-medium flex items-center gap-1.5"
                >
                  <i className="fa-solid fa-rotate-right"></i>
                  <span>重连</span>
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold"
                >
                  退出观看
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
