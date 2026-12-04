import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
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
  id: number
  category: ReportCategory
  location: string
  description: string
  severity: 'Low' | 'Medium' | 'High'
  createdAt: string
  image?: string
  imageType?: string
}

const maxImageSize = 2 * 1024 * 1024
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
      setImageError('Choose an image smaller than 2 MB.')
      return
    }
    if (file.type.startsWith('video/')) {
      try {
        const duration = await getVideoDuration(file)
        if (duration < minRecordingSeconds) {
          setImageError('Choose or record a video that is at least 5 seconds long.')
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

  function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!location.trim()) return

    const report: Report = {
        id: Date.now(),
        category,
        location: location.trim(),
        description: description.trim() || 'No additional details provided.',
        severity,
        createdAt: new Date().toISOString(),
        image: attachment?.data,
        imageType: attachment?.type,
      }
    try {
      const saved = localStorage.getItem('community-reports')
      const existingReports: Report[] = saved ? JSON.parse(saved) : []
      localStorage.setItem('community-reports', JSON.stringify([report, ...existingReports]))
      setSubmissionMessage('Report saved successfully in this browser. It has not been delivered to staff because this app is not connected to a server.')
      setSubmissionError('')
      setLocation('')
      setDescription('')
      setSeverity('Medium')
      setAttachment(undefined)
      setImageError('')
    } catch {
      setSubmissionError('This browser could not save the report. Try again after freeing browser storage.')
      setSubmissionMessage('')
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
            />
          </label>

          <div className="image-field">
            <div className="image-label">
              <span>Photo or video of the issue</span>
              <span className="image-hint">Photos up to 2 MB · Videos at least 5 seconds</span>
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
            Reports are stored in this browser only; server delivery is not configured.
          </p>
          {submissionMessage && <p className="submission-message" role="status">{submissionMessage}</p>}
          {submissionError && <p className="submission-error" role="alert">{submissionError}</p>}

          <button className="submit-button" type="submit">
            Submit report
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