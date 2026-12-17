import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Preview URLs may have previously stored demo credentials on the same origin.
// The published site keeps its existing storage key; previews are separate by server.
const authStorageKey = !import.meta.env.DEV ? 'auth-storage'
  : import.meta.env.VITE_LOCAL_EVAL === 'true' ? 'auth-storage:local-preview' : 'auth-storage:server-preview'

export interface User {
  id: number
  username: string
  real_name: string
  role: string
  org_id: number
  org_name: string
  avatar_url?: string
}

interface AuthState {
  user: User | null
  accessToken: string | null
  refreshToken: string | null
  isAuthenticated: boolean
  login: (user: User, accessToken: string, refreshToken: string) => void
  logout: () => void
  setAccessToken: (token: string) => void
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      isAuthenticated: false,
      login: (user, accessToken, refreshToken) =>
        set({ user, accessToken, refreshToken, isAuthenticated: true }),
      logout: () =>
        set({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false }),
      setAccessToken: (token) => set({ accessToken: token }),
    }),
    { name: authStorageKey },
  ),
)
