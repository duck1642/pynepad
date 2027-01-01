export interface ConfirmSpec {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

interface ActiveConfirm extends ConfirmSpec {
  resolve: (confirmed: boolean) => void
}

let active = $state<ActiveConfirm | null>(null)

export function getConfirmPrompt(): ConfirmSpec | null {
  return active
}

export function requestConfirm(spec: ConfirmSpec): Promise<boolean> {
  if (active) active.resolve(false)
  return new Promise<boolean>((resolve) => {
    active = { ...spec, resolve }
  })
}

export function resolveConfirm(confirmed: boolean): void {
  const current = active
  active = null
  current?.resolve(confirmed)
}
