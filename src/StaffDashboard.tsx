import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import './StaffDashboard.css'

type ReportStatus = 'open' | 'resolved'

type StaffReport = {
  id: string
  category: string
  location: string
  description: string
  severity: 'Low' | 'Medium' | 'High'
  created_at: string
  status: ReportStatus
  resolved_at: string | null
  media_path: string | null
  media_type: string | null
}

type MediaViewer = {
  url: string
  type: string
  location: string
}

const retentionMilliseconds = 30 * 24 * 60 * 60 * 1000

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected error occurred.'
}

function formatDate(date: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(date))
}

export default function StaffDashboard() {
  const [session, setSession] = useState<Session | null>(null)
  const [authReady, setAuthReady] = useState(!supabase)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loginError, setLoginError] = useState('')
  const [isSigningIn, setIsSigningIn] = useState(false)
  const [isStaff, setIsStaff] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [reports, setReports] = useState<StaffReport[]>([])
  const [activeTab, setActiveTab] = useState<ReportStatus>('open')
  const [dashboardError, setDashboardError] = useState('')
  const [workingReportId, setWorkingReportId] = useState('')
  const [mediaViewer, setMediaViewer] = useState<MediaViewer>()

  useEffect(() => {
    if (!supabase) return

    let active = true
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      setIsStaff(false)
      setReports([])
      setLoginError('')
    })

    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      if (error) setLoginError(error.message)
      setSession(data.session)
      setAuthReady(true)
    })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!supabase || !session) return
    const client = supabase

    let active = true
    async function loadReports() {
      setIsLoading(true)
      setDashboardError('')

      try {
        const { data: staffAccess, error: accessError } = await client.rpc('is_staff')
        if (accessError) throw accessError
        if (!active) return
        if (staffAccess !== true) {
          setIsStaff(false)
          setReports([])
          return
        }

        setIsStaff(true)
        const { data, error } = await client
          .from('reports')
          .select('id, category, location, description, severity, created_at, status, resolved_at, media_path, media_type')
          .order('created_at', { ascending: false })
        if (error) throw error

        const loadedReports = (data ?? []) as StaffReport[]
        const expirationTime = Date.now() - retentionMilliseconds
        const expiredReports = loadedReports.filter((report) =>
          report.status === 'resolved'
          && report.resolved_at
          && new Date(report.resolved_at).getTime() <= expirationTime,
        )
        const expiredIds = new Set(expiredReports.map((report) => report.id))
        const cleanupProblems: string[] = []

        for (const report of expiredReports) {
          if (report.media_path) {
            const { error: mediaError } = await client.storage
              .from('report-media')
              .remove([report.media_path])
            if (mediaError) {
              cleanupProblems.push(report.id)
              continue
            }
          }

          const { error: deleteError } = await client
            .from('reports')
            .delete()
            .eq('id', report.id)
          if (deleteError) cleanupProblems.push(report.id)
        }

        if (!active) return
        setReports(loadedReports.filter((report) => !expiredIds.has(report.id) || cleanupProblems.includes(report.id)))
        if (cleanupProblems.length > 0) {
          setDashboardError('Some expired reports could not be removed. Check staff storage permissions and try again.')
        }
      } catch (error) {
        if (active) {
          setIsStaff(false)
          setReports([])
          setDashboardError(`Could not load reports. ${getErrorMessage(error)}`)
        }
      } finally {
        if (active) setIsLoading(false)
      }
    }

    void loadReports()
    return () => {
      active = false
    }
  }, [session])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || isSigningIn) return

    setIsSigningIn(true)
    setLoginError('')
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      })
      if (error) setLoginError(error.message)
    } catch (error) {
      setLoginError(getErrorMessage(error))
    } finally {
      setIsSigningIn(false)
    }
  }

  async function signOut() {
    if (!supabase) return
    try {
      const { error } = await supabase.auth.signOut()
      if (error) setDashboardError(`Could not sign out. ${error.message}`)
    } catch (error) {
      setDashboardError(`Could not sign out. ${getErrorMessage(error)}`)
    }
  }

  async function changeStatus(report: StaffReport, status: ReportStatus) {
    if (!supabase || workingReportId) return

    setWorkingReportId(report.id)
    setDashboardError('')
    const resolvedAt = status === 'resolved' ? new Date().toISOString() : null
    try {
      const { error } = await supabase
        .from('reports')
        .update({ status, resolved_at: resolvedAt })
        .eq('id', report.id)
      if (error) throw error
      setReports((current) => current.map((item) =>
        item.id === report.id ? { ...item, status, resolved_at: resolvedAt } : item,
      ))
    } catch (error) {
      setDashboardError(`Could not update the report. ${getErrorMessage(error)}`)
    } finally {
      setWorkingReportId('')
    }
  }

  async function openAttachment(report: StaffReport) {
    if (!supabase || !report.media_path) return

    setDashboardError('')
    try {
      const { data, error } = await supabase.storage
        .from('report-media')
        .createSignedUrl(report.media_path, 120)
      if (error) throw error
      setMediaViewer({ url: data.signedUrl, type: report.media_type ?? '', location: report.location })
    } catch (error) {
      setDashboardError(`Could not open the attachment. ${getErrorMessage(error)}`)
    }
  }

  const visibleReports = reports.filter((report) => report.status === activeTab)
  const openCount = reports.filter((report) => report.status === 'open').length
  const resolvedCount = reports.filter((report) => report.status === 'resolved').length

  return (
    <div className="staff-shell">
      <header className="staff-topbar">
        <a className="staff-brand" href="/">
          <span className="staff-brand-mark" aria-hidden="true">C</span>
          <span>Civic Report <small>Staff</small></span>
        </a>
        {session && <button className="staff-signout" type="button" onClick={signOut}>Sign out</button>}
      </header>

      <main className="staff-content">
        {!isSupabaseConfigured && (
          <p className="staff-error" role="alert">Configure the Supabase project before using staff access.</p>
        )}

        {(!authReady || (session && isLoading)) && (
          <p className="staff-loading" role="status">Loading staff access…</p>
        )}

        {isSupabaseConfigured && authReady && !session && (
          <section className="staff-login-card">
            <p className="staff-eyebrow">Restricted access</p>
            <h1>Staff sign in</h1>
            <p>Only accounts explicitly approved by a project administrator can view reports.</p>
            <form onSubmit={signIn}>
              <label>
                Email
                <input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </label>
              {loginError && <p className="staff-error" role="alert">{loginError}</p>}
              <button className="staff-primary-button" type="submit" disabled={isSigningIn}>
                {isSigningIn ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
            <a className="staff-back-link" href="/">Back to report form</a>
          </section>
        )}

        {session && !isLoading && !isStaff && (
          <section className="staff-login-card">
            <p className="staff-eyebrow">Access restricted</p>
            <h1>Staff approval required</h1>
            <p>This account is not on the staff allowlist. Ask a project administrator to grant access.</p>
            {dashboardError && <p className="staff-error" role="alert">{dashboardError}</p>}
            <button className="staff-secondary-button" type="button" onClick={signOut}>Sign out</button>
          </section>
        )}

        {session && isStaff && (
          <>
            <header className="staff-heading">
              <div>
                <p className="staff-eyebrow">Internal report control</p>
                <h1>Reported Issues</h1>
                <p>Review community reports and move resolved issues to the recycle bin.</p>
              </div>
              <p className={`staff-open-alert ${openCount > 0 ? 'has-open-reports' : ''}`} role="status">
                {openCount > 0 ? `${openCount} issue${openCount === 1 ? '' : 's'} need attention` : 'No open issues'}
              </p>
            </header>

            <section className="staff-summary" aria-label="Report totals">
              <div><span>Open reports</span><strong>{openCount}</strong></div>
              <div><span>Recycle bin</span><strong>{resolvedCount}</strong></div>
            </section>

            <div className="staff-tabs" role="tablist" aria-label="Report status">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'open'}
                className={activeTab === 'open' ? 'active' : ''}
                onClick={() => setActiveTab('open')}
              >
                Open reports
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'resolved'}
                className={activeTab === 'resolved' ? 'active' : ''}
                onClick={() => setActiveTab('resolved')}
              >
                Recycle bin
              </button>
            </div>

            {activeTab === 'resolved' && (
              <p className="staff-retention-note">Resolved reports are kept for 30 days, then removed automatically when the staff dashboard loads.</p>
            )}
            {dashboardError && <p className="staff-error" role="alert">{dashboardError}</p>}

            {!isLoading && visibleReports.length === 0 && (
              <div className="staff-empty-state">
                <h2>{activeTab === 'open' ? 'No open reports' : 'Recycle bin is empty'}</h2>
                <p>{activeTab === 'open' ? 'New submissions will appear here.' : 'Resolved reports will appear here for 30 days.'}</p>
              </div>
            )}

            <div className="staff-report-list">
              {visibleReports.map((report) => (
                <article className="staff-report-card" key={report.id}>
                  <div className="staff-report-heading">
                    <div>
                      <p className="staff-category">{report.category}</p>
                      <h2>{report.location}</h2>
                    </div>
                    <span className={`staff-severity severity-${report.severity.toLowerCase()}`}>{report.severity}</span>
                  </div>
                  <p className="staff-description">{report.description}</p>
                  <p className="staff-date">Submitted {formatDate(report.created_at)}</p>
                  {report.resolved_at && <p className="staff-date">Resolved {formatDate(report.resolved_at)}</p>}
                  <div className="staff-report-actions">
                    {report.media_path && (
                      <button
                        className="staff-secondary-button"
                        type="button"
                        onClick={() => void openAttachment(report)}
                      >
                        View {report.media_type?.startsWith('video/') ? 'video' : 'photo'}
                      </button>
                    )}
                    {report.status === 'open' ? (
                      <button
                        className="staff-primary-button"
                        type="button"
                        disabled={workingReportId === report.id}
                        onClick={() => void changeStatus(report, 'resolved')}
                      >
                        {workingReportId === report.id ? 'Updating…' : 'Mark resolved'}
                      </button>
                    ) : (
                      <button
                        className="staff-secondary-button"
                        type="button"
                        disabled={workingReportId === report.id}
                        onClick={() => void changeStatus(report, 'open')}
                      >
                        {workingReportId === report.id ? 'Updating…' : 'Restore to open'}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </main>

      {mediaViewer && (
        <div className="staff-media-backdrop" role="presentation" onClick={() => setMediaViewer(undefined)}>
          <section
            className="staff-media-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`Attachment for ${mediaViewer.location}`}
            onClick={(event) => event.stopPropagation()}
          >
            <button className="staff-media-close" type="button" onClick={() => setMediaViewer(undefined)}>Close</button>
            {mediaViewer.type.startsWith('video/') ? (
              <video src={mediaViewer.url} controls autoPlay playsInline />
            ) : (
              <img src={mediaViewer.url} alt={`Report attachment for ${mediaViewer.location}`} />
            )}
          </section>
        </div>
      )}
    </div>
  )
}
