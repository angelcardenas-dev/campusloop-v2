import { CONFIGURACION_PUBLICA, validarConfiguracionPublica } from './config-publica.js';

/* Datos */
// SDK oficial supabase-js, MIT. Distribución ES por esm.sh; versión fija.
// Origen/licencia y limitaciones: tests/auth/README.md.
export const VERSION_SDK_SUPABASE = '2.119.0';
export const URL_SDK_SUPABASE = 'https://esm.sh/@supabase/supabase-js@2.119.0?bundle&target=es2022';

const CLAVE_ALCANCE_SESION = 'campusloop.auth.alcance.v1';
let persistenciaSolicitada = null;

export function configurarPersistenciaAuth(recordarme) {
  persistenciaSolicitada = recordarme === true ? 'local' : 'sesion';
}

export function finalizarPersistenciaAuth(exito) {
  try {
    if (exito && persistenciaSolicitada === 'sesion') {
      globalThis.sessionStorage?.setItem(CLAVE_ALCANCE_SESION, 'sesion');
    } else if (exito && persistenciaSolicitada === 'local') {
      globalThis.sessionStorage?.removeItem(CLAVE_ALCANCE_SESION);
    }
  } catch { /* No convertir una preferencia de almacenamiento en error de autenticación. */ }
  persistenciaSolicitada = null;
}

function crearAlmacenamientoAuth(claveSesion) {
  const almacenamiento = tipo => {
    try { return globalThis[tipo] ?? null; } catch { return null; }
  };
  const modo = () => {
    if (persistenciaSolicitada) return persistenciaSolicitada;
    try {
      return almacenamiento('sessionStorage')?.getItem(CLAVE_ALCANCE_SESION) === 'sesion' ? 'sesion' : 'local';
    } catch { return 'local'; }
  };
  return {
    getItem(clave) {
      try { return almacenamiento(modo() === 'sesion' ? 'sessionStorage' : 'localStorage')?.getItem(clave) ?? null; }
      catch { return null; }
    },
    setItem(clave, valor) {
      const seleccionado = modo();
      const principal = almacenamiento(seleccionado === 'sesion' ? 'sessionStorage' : 'localStorage');
      const secundario = almacenamiento(seleccionado === 'sesion' ? 'localStorage' : 'sessionStorage');
      if (!principal) throw new Error('El almacenamiento de sesión no está disponible.');
      principal.setItem(clave, valor);
      secundario?.removeItem(clave);
      if (clave === claveSesion && seleccionado === 'sesion') {
        almacenamiento('sessionStorage')?.setItem(CLAVE_ALCANCE_SESION, 'sesion');
      } else if (clave === claveSesion) {
        almacenamiento('sessionStorage')?.removeItem(CLAVE_ALCANCE_SESION);
      }
    },
    removeItem(clave) {
      try { almacenamiento('localStorage')?.removeItem(clave); } catch { /* El navegador puede bloquear el almacenamiento local. */ }
      try { almacenamiento('sessionStorage')?.removeItem(clave); } catch { /* Se intenta limpiar ambos alcances. */ }
      if (clave === claveSesion) {
        try { almacenamiento('sessionStorage')?.removeItem(CLAVE_ALCANCE_SESION); } catch { /* La sesión Auth sigue controlada por el SDK. */ }
      }
    },
  };
}

/* Funciones */
async function cargarSdkOficial() {
  return import(URL_SDK_SUPABASE);
}

// Factoría para pruebas aisladas. Los consumidores de la aplicación deben usar
// obtenerClienteSupabase, nunca crear otro proveedor/cliente por formulario.
export function crearProveedorCliente({
  configuracion = CONFIGURACION_PUBLICA,
  cargarSdk = cargarSdkOficial,
} = {}) {
  let promesaCliente;

  return async function obtenerCliente() {
    const validacion = validarConfiguracionPublica(configuracion);
    if (!validacion.ok) return validacion;

    if (!promesaCliente) {
      promesaCliente = (async () => {
        let sdk;
        try {
          sdk = await cargarSdk();
        } catch {
          return {
            ok: false, datos: null,
            error: { codigo: 'RED', mensaje: 'No pudimos cargar el cliente de Supabase. Revisa la conexión e inténtalo de nuevo.' },
          };
        }

        try {
          if (typeof sdk?.createClient !== 'function') {
            return {
              ok: false, datos: null,
              error: { codigo: 'CONFIGURACION', mensaje: 'No se pudo inicializar el cliente de Supabase.' },
            };
          }
          const storageKey = `sb-${new URL(validacion.datos.supabaseUrl).hostname.split('.')[0]}-auth-token`;
          const cliente = sdk.createClient(
            validacion.datos.supabaseUrl,
            validacion.datos.supabasePublishableKey,
            { auth: {
              persistSession: true,
              storageKey,
              storage: crearAlmacenamientoAuth(storageKey),
              autoRefreshToken: true,
              detectSessionInUrl: true,
              flowType: 'pkce',
              debug: false,
            } },
          );
          return { ok: true, datos: cliente, error: null };
        } catch {
          return {
            ok: false, datos: null,
            error: { codigo: 'CONFIGURACION', mensaje: 'No se pudo inicializar el cliente de Supabase.' },
          };
        }
      })();
    }

    const creacion = promesaCliente;
    const resultado = await creacion;
    // Permitir reintento explícito después de una carga fallida, sin bucles.
    if (!resultado.ok && promesaCliente === creacion) promesaCliente = undefined;
    return resultado;
  };
}

// El módulo ES se evalúa una sola vez por página; incluso llamadas concurrentes
// comparten la misma creación. Importar el archivo no descarga el SDK.
export const obtenerClienteSupabase = crearProveedorCliente();
