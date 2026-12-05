import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import StaffDashboard from './StaffDashboard'
import './App.css'

type ReportCategory =
  | 'Pothole'
  | 'Power pole'
  | 'Street light'
  | 'Water issue'
  | 'Road damage'
  | 'Garbage'
  | 'Other'

type Report = {
  id: string
  category: ReportCategory
  location: string
  description: string
  severity: 'Low' | 'Medium' | 'High'
}

const maxImageSize = 2 * 1024 * 1024
const maxVideoSize = 50 * 1024 * 1024
const minRecordingSeconds = 5

function getVideoDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    const cleanup = () => {
      URL.revokeObjectURL(url)
      video.removeAttribute('src')
      video.load()
    }

    video.onloadedmetadata = () => {
      const duration = video.duration
      cleanup()
      resolve(duration)
    }
    video.onerror = () => {
      cleanup()
      reject(new Error('Could not read the video duration.'))
    }
    video.src = url
  })
}

const categories: Array<{ name: ReportCategory; icon: string }> = [
  { name: 'Pothole', icon: '●' },
  { name: 'Power pole', icon: '⌁' },
  { name: 'Street light', icon: '☼' },
  { name: 'Water issue', icon: '◒' },
  { name: 'Road damage', icon: '≋' },
  { name: 'Garbage', icon: '♲' },
  { name: 'Other', icon: '+' },
]

function normalizeMediaDataUrl(data: string, type: string): string {
  const mediaType = type.split(';')[0]
  if (!mediaType.startsWith('video/')) return data

  const base64Separator = data.indexOf(';base64,')
  if (base64Separator < 0) return data
  return `data:${mediaType};base64,${data.slice(base64Separator + ';base64,'.length)}`
}

function App() {
  return window.location.pathname === '/staff' ? <StaffDashboard /> : <ReportForm />
}

function ReportForm() {
  const cameraVideoRef = useRef<HTMLVideoElement>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordingChunksRef = useRef<Blob[]>([])
  const recordingStartRef = useRef(0)
  const recordingTimerRef = useRef<number | null>(null)
  const discardRecordingRef = useRef(false)
  const [category, setCategory] = useState<ReportCategory>('Pothole')
  const [location, setLocation] = useState('')
  const [description, setDescription] = useState('')
  const [severity, setSeverity] = useState<Report['severity']>('Medium')
  const [attachment, setAttachment] = useState<{ data: string; type: string }>()
  const [mediaViewer, setMediaViewer] = useState<{ data: string; type: string; alt: string }>()
  const [mediaViewerError, setMediaViewerError] = useState('')
  const [imageError, setImageError] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraStream, setCameraStream] = useState<MediaStream>()
  const [isRecording, setIsRecording] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [submissionMessage, setSubmissionMessage] = useState('')
  const [submissionError, setSubmissionError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (cameraVideoRef.current && cameraStream) {
      cameraVideoRef.current.srcObject = cameraStream
    }

    return () => cameraStream?.getTracks().forEach((track) => track.stop())
  }, [cameraStream])

  async function selectImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      setImageError('Please choose an image or video file.')
      return
    }
    if (file.type.startsWith('image/') && file.size > maxImageSize) {
      setImageError('Choose an image smaller than 5 MB.')
      return
    }
    if (file.type.startsWith('video/')) {
      if (file.size > maxVideoSize) {
        setImageError('Choose a video smaller than 50 MB.')
        return
      }
      try {
        const duration = await getVideoDuration(file)
        if (duration < minRecordingSeconds) {
          setImageError('Record a video that is at least 5 seconds long.')
          return
        }
      } catch {
        setImageError('Could not check this video. Please choose another file.')
        return
      }
    }

    try {
      const reader = new FileReader()
      const imageData = await new Promise<string>((resolve, reject) => {
        reader.onload = () => {
          if (typeof reader.result === 'string') resolve(reader.result)
          else reject(new Error('Could not read the selected image.'))
        }
        reader.onerror = () => reject(reader.error ?? new Error('Could not read the selected image.'))
        reader.readAsDataURL(file)
      })
      const type = file.type.split(';')[0]
      setAttachment({ data: normalizeMediaDataUrl(imageData, type), type })
      setImageError('')
    } catch {
      setImageError('The selected file could not be opened. Please try another file.')
    }
  }

  async function openCamera() {
    setCameraError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is not available in this browser. Use a secure connection or upload a file.')
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: true,
      })
      setCameraStream(stream)
      setCameraOpen(true)
    } catch {
      setCameraError('Could not access the camera or microphone. Check browser permissions and try again.')
    }
  }

  function closeCamera() {
    const recorder = recorderRef.current
    if (recorder?.state === 'recording') {
      discardRecordingRef.current = true
      recorder.stop()
    }
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current)
      recordingTimerRef.current = null
    }
    recorderRef.current = null
    setIsRecording(false)
    setCameraOpen(false)
    setCameraStream(undefined)
  }

  function capturePhoto() {
    const video = cameraVideoRef.current
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCameraError('The camera is not ready yet. Please wait a moment and try again.')
      return
    }

    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const context = canvas.getContext('2d')
    if (!context) {
      setCameraError('Could not capture a photo from the camera.')
      return
    }

    context.drawImage(video, 0, 0)
    setAttachment({ data: canvas.toDataURL('image/jpeg', 0.85), type: 'image/jpeg' })
    setImageError('')
    setCameraError('')
  }

  function startVideoRecording() {
    if (!cameraStream || typeof MediaRecorder === 'undefined') {
      setCameraError('Video recording is not supported by this browser.')
      return
    }

    try {
      const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/mp4']
        .find((type) => MediaRecorder.isTypeSupported(type))
      const recorder = new MediaRecorder(cameraStream, {
        videoBitsPerSecond: 400_000,
        audioBitsPerSecond: 64_000,
        ...(mimeType ? { mimeType } : {}),
      })

      recordingChunksRef.current = []
      discardRecordingRef.current = false
      recordingStartRef.current = Date.now()
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data)
      }
      recorder.onstop = async () => {
        if (!discardRecordingRef.current && recordingChunksRef.current.length > 0) {
          const type = (recorder.mimeType || 'video/webm').split(';')[0]
          const blob = new Blob(recordingChunksRef.current, { type })
          if (blob.size > maxVideoSize) {
            setImageError('The recorded video is larger than 50 MB. Record a shorter clip and try again.')
          } else {
            try {
              const reader = new FileReader()
              const data = await new Promise<string>((resolve, reject) => {
                reader.onload = () => {
                  if (typeof reader.result === 'string') resolve(reader.result)
                  else reject(new Error('Could not read the recorded video.'))
                }
                reader.onerror = () => reject(reader.error ?? new Error('Could not read the recorded video.'))
                reader.readAsDataURL(blob)
              })
              setAttachment({ data, type })
              setImageError('')
            } catch {
              setImageError('The recorded video could not be loaded. Please try again.')
            }
          }
        }
        recordingChunksRef.current = []
        closeCamera()
      }

      recorder.start(1000)
      recorderRef.current = recorder
      setRecordingSeconds(0)
      setIsRecording(true)
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds(Math.floor((Date.now() - recordingStartRef.current) / 1000))
      }, 250)
      setCameraError('')
    } catch {
      setCameraError('Could not start video recording. Please try again.')
    }
  }

  function stopAndSaveVideo() {
    const elapsed = (Date.now() - recordingStartRef.current) / 1000
    if (elapsed < minRecordingSeconds) return
    recorderRef.current?.stop()
  }

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!location.trim() || isSubmitting) return

    setSubmissionMessage('')
    setSubmissionError('')
    setIsSubmitting(true)
    const reportId = crypto.randomUUID()
    let mediaPath: string | null = null

    try {
      if (!supabase) {
        throw new Error('Backend is not configured. Add the Supabase project URL and publishable key to .env.local.')
      }

      if (attachment) {
        const response = await fetch(attachment.data)
        if (!response.ok) throw new Error('Could not prepare the attached media for upload.')
        const mediaBlob = await response.blob()
        const maxSize = attachment.type.startsWith('image/') ? maxImageSize : maxVideoSize
        if (mediaBlob.size > maxSize) {
          throw new Error(attachment.type.startsWith('image/')
            ? 'Choose an image smaller than 2 MB.'
            : 'Choose a video smaller than 50 MB.')
        }

        const extension = attachment.type.split('/')[1]?.replace(/[^a-zA-Z0-9]/g, '') || 'bin'
        mediaPath = `reports/${reportId}.${extension}`
        const { error: uploadError } = await supabase.storage
          .from('report-media')
          .upload(mediaPath, mediaBlob, { contentType: attachment.type, upsert: false })
        if (uploadError) throw new Error(`Attachment upload failed: ${uploadError.message}`)
      }

      const report: Report = {
        id: reportId,
        category,
        location: location.trim(),
        description: description.trim() || 'No additional details provided.',
        severity,
      }
      const { error: reportError } = await supabase.from('reports').insert({
        ...report,
        media_path: mediaPath,
        media_type: attachment?.type ?? null,
      })
      if (reportError) {
        const cleanupNote = mediaPath ? ' The uploaded attachment may need cleanup.' : ''
        throw new Error(`The report could not be saved: ${reportError.message}.${cleanupNote}`)
      }

      setSubmissionMessage('Report received successfully by the reporting system. Staff notifications are not configured.')
      setLocation('')
      setDescription('')
      setSeverity('Medium')
      setAttachment(undefined)
      setImageError('')
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'An unexpected error occurred.'
      setSubmissionError(`Could not submit report. ${reason}`)
    } finally {
      setIsSubmitting(false)
    }
  }

  function openMediaViewer(data: string, type: string, alt: string) {
    const mediaType = type.split(';')[0]
    setMediaViewer({ data: normalizeMediaDataUrl(data, mediaType), type: mediaType, alt })
    setMediaViewerError('')
  }

  return (
    <main className="app-shell">
      <nav className="topbar" aria-label="Primary navigation">
        <a className="brand" href="#" aria-label="Civic Report home">
          <span className="brand-mark" aria-hidden="true">C</span>
          <span>Civic Report</span>
        </a>
        <a className="staff-entry" href="/staff">Staff sign in</a>
      </nav>

      <section className="hero-panel">
        <div className="hero-copy">
          <p className="eyebrow">Community action</p>
          <h1>Report an issue.<br />Help improve our community.</h1>
          <p className="hero-text">
            Tell us what needs attention and help keep your neighbourhood safe and connected.
          </p>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="sun" />
          <div className="hill hill-back" />
          <div className="hill hill-front" />
          <div className="road" />
          <div className="marker"><span>!</span></div>
        </div>
      </section>

      <section className="content-grid">
        <form id="report" className="report-card" onSubmit={submitReport}>
          <div className="card-heading">
            <div>
              <p className="step">New report</p>
              <h2>What needs attention?</h2>
            </div>
            <span className="step-count">1 of 1</span>
          </div>

          <fieldset>
            <legend>Issue category</legend>
            <div className="category-grid">
              {categories.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  className={`category-option ${category === item.name ? 'selected' : ''}`}
                  onClick={() => setCategory(item.name)}
                  aria-pressed={category === item.name}
                >
                  <span className="category-icon" aria-hidden="true">{item.icon}</span>
                  <span>{item.name}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="form-row">
            <label>
              Location
              <input
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                placeholder="Street, landmark or area"
                maxLength={500}
                required
              />
            </label>
            <label>
              Severity
              <select
                value={severity}
                onChange={(event) => setSeverity(event.target.value as Report['severity'])}
              >
                <option>Low</option>
                <option>Medium</option>
                <option>High</option>
              </select>
            </label>
          </div>

          <label>
            Description
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Describe the issue and any useful details..."
              rows={4}
              maxLength={5000}
            />
          </label>

          <div className="image-field">
            <div className="image-label">
              <span>Photo or video of the issue</span>
              <span className="image-hint">Photos up to 2 MB · Videos 5 seconds to 50 MB</span>
            </div>
            <div className="image-actions">
              <button className="image-button" type="button" onClick={openCamera}>
                <span aria-hidden="true">⌁</span>
                Open camera
              </button>
              <label className="image-button">
                <span aria-hidden="true">↑</span>
                Upload photo or video
                <input
                  type="file"
                  accept="image/*,video/*"
                  onChange={selectImage}
                  aria-label="Choose a photo or video to attach"
                />
              </label>
            </div>
            {cameraOpen && cameraStream && (
              <div className="camera-panel">
                <video ref={cameraVideoRef} className="camera-preview" autoPlay muted playsInline />
                <div className="camera-controls">
                  {!isRecording ? (
                    <>
                      <button className="camera-control" type="button" onClick={capturePhoto}>Capture photo</button>
                      <button className="camera-control record" type="button" onClick={startVideoRecording}>Record video</button>
                      <button className="camera-control secondary" type="button" onClick={closeCamera}>Close camera</button>
                    </>
                  ) : (
                    <>
                      <span className="recording-status" role="status">
                        Recording {recordingSeconds}s / {minRecordingSeconds}s minimum
                      </span>
                      <button
                        className="camera-control record"
                        type="button"
                        onClick={stopAndSaveVideo}
                        disabled={recordingSeconds < minRecordingSeconds}
                        aria-label="Stop and save the video recording"
                      >
                        Stop & save video
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            {cameraError && <p className="image-error" role="alert">{cameraError}</p>}
            {imageError && <p className="image-error" role="alert">{imageError}</p>}
            {attachment && (
              <div className="image-preview">
                <button
                  className="attachment-open"
                  type="button"
                  onClick={() => openMediaViewer(attachment.data, attachment.type, 'Attached issue media')}
                >
                  {attachment.type.startsWith('video/') ? (
                    <>
                      <video src={normalizeMediaDataUrl(attachment.data, attachment.type)} muted playsInline preload="metadata" />
                      <span className="video-open-label">Play video</span>
                    </>
                  ) : (
                    <img src={attachment.data} alt="Open attached issue photo" />
                  )}
                </button>
                <button type="button" onClick={() => setAttachment(undefined)}>Remove attachment</button>
              </div>
            )}
          </div>

          <p className="local-only-note">
            {isSupabaseConfigured
              ? 'Reports are stored in the reporting system. Staff notifications are not configured.'
              : 'Backend setup is required before reports can be submitted. See the Supabase setup in README.md.'}
          </p>
          {submissionMessage && <p className="submission-message" role="status">{submissionMessage}</p>}
          {submissionError && <p className="submission-error" role="alert">{submissionError}</p>}

          <button className="submit-button" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Submitting report…' : 'Submit report'}
            <span aria-hidden="true">→</span>
          </button>
        </form>
      </section>
      {mediaViewer && (
        <div
          className="media-viewer-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) setMediaViewer(undefined)
          }}
        >
          <section className="media-viewer" role="dialog" aria-modal="true" aria-label={mediaViewer.alt}>
            <button
              className="media-viewer-close"
              type="button"
              onClick={() => setMediaViewer(undefined)}
              aria-label="Close media viewer"
            >
              ×
            </button>
            {mediaViewer.type.startsWith('video/') ? (
              <video
                src={mediaViewer.data}
                controls
                playsInline
                preload="metadata"
                onError={() => setMediaViewerError('This video format could not be played in your browser. Try an MP4 or WebM video.')}
              />
            ) : (
              <img
                src={mediaViewer.data}
                alt={mediaViewer.alt}
                onError={() => setMediaViewerError('This photo could not be opened. Please try uploading it again.')}
              />
            )}
            {mediaViewerError && <p className="media-viewer-error" role="alert">{mediaViewerError}</p>}
          </section>
        </div>
      )}
    </main>
  )
}

export default App