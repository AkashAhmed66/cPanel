import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { PERM, PUBLIC, SESSION_ONLY } from '../rbac/decorators';

export interface RouteInfo { method: string; path: string; perm?: string; isPublic: boolean; sessionOnly: boolean; controller: string }
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

/** Every HTTP route the application serves, with the access rule attached to it. Used by the API documentation and by the security tests. */
export function listRoutes(app: { get: (t: any) => any }): RouteInfo[] {
  const reflector = new Reflector(); const out: RouteInfo[] = [];
  for (const mod of (app.get(ModulesContainer) as ModulesContainer).values()) {
    for (const w of mod.controllers.values()) {
      if (!w.metatype || !w.instance) continue; const proto = Object.getPrototypeOf(w.instance);
      const base = Reflect.getMetadata(PATH_METADATA, w.metatype) as string | undefined;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const fn = proto[name]; if (typeof fn !== 'function') continue;
        const p = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined; const m = Reflect.getMetadata(METHOD_METADATA, fn) as number | undefined;
        if (p === undefined || m === undefined) continue;
        const full = '/' + [base, p].filter((x) => x && x !== '/').join('/').replace(/\/+/g, '/').replace(/^\//, '');
        out.push({ method: METHODS[m], path: full, perm: reflector.getAllAndOverride<string>(PERM, [fn, w.metatype]), isPublic: !!reflector.getAllAndOverride(PUBLIC, [fn, w.metatype]), sessionOnly: !!reflector.getAllAndOverride(SESSION_ONLY, [fn, w.metatype]), controller: w.metatype.name });
      }
    }
  }
  return out;
}
