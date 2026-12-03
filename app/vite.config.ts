import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// GitHub Pages 주소가 https://gkerala.github.io/5-main-quest-lol-rag-chatbot/ 이므로 base를 저장소 이름으로 둔다.
export default defineConfig({
  plugins: [react()],
  base: '/5-main-quest-lol-rag-chatbot/',
})
