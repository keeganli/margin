import { useEffect, useState } from 'react'
import { releaseNotes } from '../../shared/release-notes'
import { api } from './api'

export function ReleaseNotes() {
  const [version, setVersion] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => { void api.version().then(setVersion).catch(() => setFailed(true)) }, [])
  return <div className="release-notes">
    <h2>更新日志</h2>
    <p>当前安装版本：{version ? <strong>v{version}</strong> : failed ? '无法读取版本' : '读取中…'}</p>
    {releaseNotes.filter((note) => note.publishedOn || note.version === version).map((note) => (
      <section key={note.version}>
        <h3>v{note.version} · {note.channel}{note.version === version && ' · 当前版本'}</h3>
        <p className="release-date">{note.publishedOn ? <>发布日期：<time dateTime={note.publishedOn}>{note.publishedOn}</time></> : '本机试装，尚未发布'}</p>
        {([['试一试', note.howToUse], ['新增功能', note.features], ['改进与修复', note.fixes], ['维护', note.maintenance]] as const).map(([label, items]) => items?.length ? (
          <div key={label}><h4>{label}</h4><ul>{items.map((item) => <li key={item}>{item}</li>)}</ul></div>
        ) : null)}
      </section>
    ))}
  </div>
}
