/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, any>
  export default component
}

declare global {
  interface Window {
    api: import('@shared/types').GitApi
  }
}

export {}