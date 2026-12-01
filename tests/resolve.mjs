// Lets Node's type stripping run the app's extensionless TypeScript imports (`./blocks` → `./blocks.ts`).
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (!/^\.{1,2}\//.test(specifier) || /\.[cm]?[jt]s$/.test(specifier)) throw error
      return next(`${specifier}.ts`, context)
    }
  },
})
