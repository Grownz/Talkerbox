<script lang="ts">
  import { onMount } from 'svelte'
  import { getVersion } from '@tauri-apps/api/app'
  import { api, errText, formatBytes, progressText, type Settings } from './api'
  import Btn from './Btn.svelte'
  import Icon from './Icon.svelte'
  import JobStatus from './JobStatus.svelte'
  import { COMPONENTS, LICENSE_URL, NOTICES_URL, REPO_URL } from './licences'
  import { updater } from './update.svelte'

  let { settings = $bindable(), onError }: { settings: Settings | null; onError: (msg: string) => void } = $props()

  let version = $state('')
  onMount(() => {
    getVersion().then((v) => (version = v), () => {})
  })

  const open = (url: string) => api.openLink(url).catch((e) => onError(errText(e)))

  // Links open in the system browser, never inside the app window (also for Ctrl+click and middle click).
  function onLinkClick(e: MouseEvent) {
    const a = (e.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (!a) return
    e.preventDefault()
    if (e.type === 'click' || e.button === 1) open(a.href)
  }

  async function openNotices() {
    try {
      if (!(await api.openNotices())) await open(NOTICES_URL)
    } catch (e) {
      onError(errText(e))
    }
  }

  const groups = [
    { title: 'Shipped with the installer', items: COMPONENTS.filter((c) => c.source === 'shipped') },
    { title: 'Downloaded on request', items: COMPONENTS.filter((c) => c.source === 'download') },
  ]
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (delegated link clicks; links handle Enter themselves) -->
<div class="page-in about" onclick={onLinkClick} onauxclick={onLinkClick}>
  <header class="ph">
    <h1>About &amp; licences</h1>
    <p>Talkerbox is free software under the MIT License. It ships and downloads third-party components under their own licences.</p>
  </header>
  <div class="card">
    <div class="card-h">
      <span class="logo-tile"><Icon name="logo" /></span>
      <h2>Talkerbox {#if version}<span class="ver">v{version}</span>{/if}</h2>
    </div>
    <ul class="about-links">
      <li><Icon name="link" /><a href={REPO_URL} title="Open the project on GitHub in your browser">Project on GitHub</a></li>
      <li><Icon name="file" /><a href={LICENSE_URL} title="Open the MIT License text on GitHub in your browser">MIT License</a></li>
    </ul>
  </div>
  <div class="card">
    <div class="card-h">
      <h2>Updates</h2>
      <Btn
        icon="refresh"
        label={updater.checking ? 'Checking…' : 'Check for updates'}
        class="ghost sm"
        title="Ask GitHub whether a newer Talkerbox release exists (sends no personal data)"
        disabled={updater.checking || updater.job.busy}
        onclick={updater.check}
      />
    </div>
    {#if updater.info}
      <p class="help">
        Talkerbox {updater.info.version} is available ({formatBytes(updater.info.size)}). Updating downloads the installer
        from GitHub, closes Talkerbox, installs the new version and starts it again. Your settings and downloaded models stay.
      </p>
      <div class="acts">
        {#if updater.job.busy}
          <Btn icon="x" label="Cancel" class="ghost sm" onclick={() => updater.job.cancel()} />
        {:else}
          <Btn icon="download" label="Update now" title="Download the new version, install it and restart Talkerbox" onclick={updater.install} />
          <Btn icon="link" label="Release notes" class="ghost sm" onclick={updater.notes} />
        {/if}
      </div>
      <JobStatus job={updater.job} text={progressText(updater.job.progress)} />
    {:else if updater.error}
      <p class="err-text" role="alert">{updater.error}</p>
    {:else if updater.checked}
      <p class="ok-text">Talkerbox {version} is up to date.</p>
    {:else}
      <p class="help">Compares your version with the newest release on GitHub. Nothing is downloaded until you click Update now.</p>
    {/if}
    {#if settings}
      <button
        type="button"
        class="switch"
        role="switch"
        aria-checked={settings.checkUpdates}
        aria-label="Check for updates when Talkerbox starts"
        title={settings.checkUpdates ? 'Talkerbox asks GitHub once when it opens, and updates downloaded speech model files that a new Talkerbox version replaces; click to turn this off' : 'Click to have Talkerbox look for updates when it opens'}
        onclick={() => settings && (settings.checkUpdates = !settings.checkUpdates)}
        ><span class="track"></span><span class="swl">Check for updates at startup</span></button
      >
    {/if}
  </div>
  <div class="card">
    <div class="card-h">
      <h2>Third-party components</h2>
      <Btn
        icon="file"
        label="Full notices"
        class="ghost sm"
        title="Open THIRD_PARTY_NOTICES.md (all components and licence texts) from the install folder; opens it on GitHub when it is not there"
        onclick={openNotices}
      />
    </div>
    {#each groups as g (g.title)}
      <h3 class="lic-h">{g.title}</h3>
      <ul class="list">
        {#each g.items as c (c.name)}
          <li class="item">
            <span class="txt">
              <a class="n" href={c.url} title={`Open ${c.url} in your browser`}>{c.name}</a>
              <span class="s">{c.licence}</span>
            </span>
          </li>
        {/each}
      </ul>
    {/each}
  </div>
</div>
