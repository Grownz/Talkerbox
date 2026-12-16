// App update state shared by the notice banner (App.svelte) and the Updates card (About.svelte).
import { getVersion } from '@tauri-apps/api/app'
import { api, errText, type UpdateInfo } from './api'
import { Job } from './job.svelte'

class Updater {
  /** The newer release, if the last check found one. */
  info = $state<UpdateInfo | null>(null)
  current = $state('')
  checking = $state(false)
  /** The last check finished without an error. */
  checked = $state(false)
  error = $state('')
  /** The user hid the banner for this session. */
  dismissed = $state(false)
  readonly job = new Job()

  /** Asks GitHub; errors stay in `error` (the startup check never interrupts the user with them). */
  check = async () => {
    if (this.checking) return
    this.checking = true
    this.error = ''
    try {
      this.current ||= await getVersion().catch(() => '')
      this.info = await api.checkUpdate()
      this.checked = true
      if (this.info) this.dismissed = false
    } catch (e) {
      this.error = errText(e)
    } finally {
      this.checking = false
    }
  }

  /** Downloads and starts the installer; the backend quits the app once it runs. */
  install = () => {
    this.job.run((id, p) => api.installUpdate(id, p), 'Starting the installer…')
  }

  notes = () => {
    if (this.info) api.openLink(this.info.pageUrl).catch((e) => (this.error = errText(e)))
  }
}

export const updater = new Updater()
