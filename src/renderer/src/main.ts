import { createApp } from 'vue'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import '@fontsource-variable/cascadia-code'
import App from './App.vue'
import { applyTheme, state } from './store'
import { createTauriApi, installTauriWindowBehaviors } from './tauri-api'
import './styles.css'

if ('__TAURI_INTERNALS__' in window) {
  window.api = createTauriApi()
  installTauriWindowBehaviors()
}

applyTheme(state.theme)
createApp(App).mount('#app')