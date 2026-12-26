import { useState } from 'react'
import type { ContentItem } from './index'

export const statusLabelMap: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  archived: '已归档',
}

// 上传接口给出 /uploads/...，手动填写的视频或封面可为完整的 HTTP(S) 地址。
export function mediaSource(value: string | null | undefined, apiBase: URL) {
  const path = value?.trim()
  if (!path || /[\\\u0000-\u001f]/.test(path)) return
  try {
    const uploaded = path.startsWith('/uploads/')
    if (!uploaded && !/^https?:\/\/[^/]/i.test(path)) return
    const url = new URL(path, apiBase)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
    if (uploaded && !url.pathname.startsWith('/uploads/')) return
    return url.href
  } catch {
    return
  }
}

function pauseOnRemoval(player: HTMLVideoElement | null) {
  if (player) return () => player.pause()
}

export default function ContentPreview({ item, apiBase }: { item: ContentItem; apiBase: URL }) {
  const [coverFailed, setCoverFailed] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const isVideo = item.content_type === 'video'
  const cover = mediaSource(item.cover_image_url, apiBase)
  const video = isVideo ? mediaSource(item.video_url, apiBase) : undefined
  const duration = item.video_duration ?? 0

  return (
    <article className="content-preview">
      <h2>{item.title}</h2>
      <div className="content-preview-meta">
        <span>{statusLabelMap[item.status]}</span>
        <span>{item.is_public ? '公开' : '非公开'}</span>
        {item.category_name && <span>{item.category_name}</span>}
        {item.source && <span>来源　{item.source}</span>}
        {isVideo && duration > 0 && <span>时长　{Math.floor(duration / 60)} 分 {duration % 60} 秒</span>}
      </div>

      {video && !videoFailed ? (
        <video
          ref={pauseOnRemoval}
          controls playsInline preload="none"
          aria-label={item.title}
          src={video} poster={cover}
          onError={() => setVideoFailed(true)}
        />
      ) : cover && !coverFailed ? (
        <img src={cover} alt="内容封面" referrerPolicy="no-referrer" onError={() => setCoverFailed(true)} />
      ) : item.cover_image_url ? (
        <p role="status">封面暂时无法显示</p>
      ) : null}

      {isVideo && (
        <div className="content-preview-video">
          {!video && <p>暂无可用的视频地址</p>}
          {videoFailed && <p role="status">当前浏览器无法播放该视频，请检查网络或打开原地址。</p>}
          {video && <a href={video} target="_blank" rel="noopener noreferrer">在新标签页打开视频原地址</a>}
        </div>
      )}
      {item.summary?.trim() && <p className="content-preview-summary"><strong>摘要　</strong>{item.summary}</p>}
      {!isVideo && <p>{item.body_text?.trim() ? item.body_text : '暂无正文'}</p>}
    </article>
  )
}
