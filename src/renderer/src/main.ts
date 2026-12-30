import { createApp } from 'vue'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import '@fontsource-variable/cascadia-code'
import App from './App.vue'
import { applyTheme, state } from './store'
import './styles.css'

applyTheme(state.theme)
createApp(App).mount('#app')
