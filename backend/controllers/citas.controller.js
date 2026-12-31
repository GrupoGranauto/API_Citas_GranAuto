const postgresService = require('../services/postgres.service');

// Expresión regular para validar formato YYYY-MM-DD
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// Número de serie completo (VIN): 17 letras y números
const SERIE_REGEX = /^[A-Z0-9]{17}$/;

// Máximo de registros por petición. Evita lotes gigantes que disparan costo y
// latencia (protección contra DoS/abuso accidental).
const MAX_REGISTROS = 1000;

/**
 * Valida que una cadena sea una fecha real en formato YYYY-MM-DD.
 * No basta el formato: "2026-13-45" cumple el patrón pero no es una fecha válida,
 * y una fecha inválida rompería la deduplicación (la llave usa FECHA_CAPTURA).
 */
function esFechaValida(str) {
  if (!DATE_REGEX.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Deduplica un lote por la tupla (FOLIO_CITA, AGENCIA, FECHA_CAPTURA).
 * Si la misma llave aparece varias veces, gana el último registro del arreglo.
 * La llave se arma con JSON.stringify para que sea inequívoca (concatenar con "-"
 * colisiona si algún campo contiene guiones).
 */
function deduplicarLote(registros) {
  const mapaPorLlave = new Map();
  for (const reg of registros) {
    const llave = JSON.stringify([reg.FOLIO_CITA, reg.AGENCIA, reg.FECHA_CAPTURA]);
    mapaPorLlave.set(llave, reg);
  }
  return Array.from(mapaPorLlave.values());
}

/**
 * Controlador para la creación e inserción de citas de servicio.
 * El almacenamiento primario ahora es PostgreSQL (Railway).
 */
async function crearCitas(req, res, next) {
  try {
    // 1. Validar que exista cuerpo en la petición
    if (!req.body) {
      return res.status(400).json({
        ok: false,
        mensaje: "El cuerpo de la petición no puede estar vacío"
      });
    }

    // 2. Normalizar payload a un arreglo
    let registros = [];
    if (Array.isArray(req.body)) {
      registros = req.body;
    } else if (typeof req.body === 'object' && req.body !== null) {
      registros = [req.body];
    } else {
      return res.status(400).json({
        ok: false,
        mensaje: "El cuerpo de la petición debe ser un objeto o un arreglo de objetos"
      });
    }

    if (registros.length === 0) {
      return res.status(400).json({
        ok: false,
        mensaje: "No se proporcionaron registros de citas para insertar"
      });
    }

    // 2.1 Limitar el tamaño del lote para proteger la base de datos de peticiones abusivas.
    if (registros.length > MAX_REGISTROS) {
      return res.status(400).json({
        ok: false,
        mensaje: `El lote excede el máximo de ${MAX_REGISTROS} registros por petición`
      });
    }

    // 3. Validar requeridos y formato de fechas para cada registro
    for (let i = 0; i < registros.length; i++) {
      const reg = registros[i];

      if (!reg || typeof reg !== 'object' || Array.isArray(reg)) {
        return res.status(400).json({
          ok: false,
          mensaje: `El registro en la posición ${i} debe ser un objeto`
        });
      }

      // Campos requeridos mínimos
      if (!reg.FOLIO_CITA) {
        return res.status(400).json({ ok: false, mensaje: "Campo requerido: FOLIO_CITA" });
      }
      if (!reg.FECHA_CITA) {
        return res.status(400).json({ ok: false, mensaje: "Campo requerido: FECHA_CITA" });
      }
      if (!reg.AGENCIA) {
        return res.status(400).json({ ok: false, mensaje: "Campo requerido: AGENCIA" });
      }
      if (!reg.NOMBRE) {
        return res.status(400).json({ ok: false, mensaje: "Campo requerido: NOMBRE" });
      }
      // FECHA_CAPTURA es requerida porque forma parte de la llave de deduplicación
      if (!reg.FECHA_CAPTURA) {
        return res.status(400).json({ ok: false, mensaje: "Campo requerido: FECHA_CAPTURA" });
      }

      // Validar que FECHA_CITA sea una fecha real en formato YYYY-MM-DD
      if (!esFechaValida(reg.FECHA_CITA)) {
        return res.status(400).json({
          ok: false,
          mensaje: "Formato inválido para FECHA_CITA. Debe ser una fecha real YYYY-MM-DD"
        });
      }

      // Validar que FECHA_CAPTURA sea una fecha real en formato YYYY-MM-DD
      if (!esFechaValida(reg.FECHA_CAPTURA)) {
        return res.status(400).json({
          ok: false,
          mensaje: "Formato inválido para FECHA_CAPTURA. Debe ser una fecha real YYYY-MM-DD"
        });
      }
    }

    // 3.1 Deduplicar dentro del mismo lote (gana el último registro por llave).
    registros = deduplicarLote(registros);

    // 4. Formatear los registros. Solo los campos que provienen del DMS; cualquier
    // otro campo del payload se ignora.
    const registrosFormateados = registros.map((reg) => {
      return {
        FOLIO_CITA:            reg.FOLIO_CITA ? String(reg.FOLIO_CITA) : null,
        FECHA_CAPTURA:         reg.FECHA_CAPTURA ? String(reg.FECHA_CAPTURA) : null,
        FECHA_CITA:            reg.FECHA_CITA ? String(reg.FECHA_CITA) : null,
        HORA_CITA:             reg.HORA_CITA ? String(reg.HORA_CITA) : null,
        CAPTURO_CITA:          reg.CAPTURO_CITA ? String(reg.CAPTURO_CITA) : null,
        ORIGEN_CITA:           reg.ORIGEN_CITA ? String(reg.ORIGEN_CITA) : null,
        TIPO_CITA:             reg.TIPO_CITA ? String(reg.TIPO_CITA) : null,
        TIPO_SERVICIO:         reg.TIPO_SERVICIO ? String(reg.TIPO_SERVICIO) : null,
        AGENCIA:               reg.AGENCIA ? String(reg.AGENCIA) : null,
        NOMBRE:                reg.NOMBRE ? String(reg.NOMBRE) : null,
        TELEFONO:              reg.TELEFONO ? String(reg.TELEFONO) : null,
        MODELO:                reg.MODELO ? String(reg.MODELO) : null,
        ANO:                   reg.ANO ? String(reg.ANO) : null,
        SERIE:                 reg.SERIE ? String(reg.SERIE) : null,
        ASESOR_SERVICIO:       reg.ASESOR_SERVICIO ? String(reg.ASESOR_SERVICIO) : null,
        // Campo del esquema destino
        HIGHLIGHT_MES_ANTERIOR: reg.HIGHLIGHT_MES_ANTERIOR ? String(reg.HIGHLIGHT_MES_ANTERIOR) : null,
        ESTATUS:               reg.ESTATUS ? String(reg.ESTATUS) : null,
        TELEFONO_CASA:         reg.TELEFONO_CASA ? String(reg.TELEFONO_CASA) : null,
        TELEFONO_OFICINA:      reg.TELEFONO_OFICINA ? String(reg.TELEFONO_OFICINA) : null,
        PLACAS:                reg.PLACAS ? String(reg.PLACAS) : null,
        CODIGO_POSTAL:         reg.CODIGO_POSTAL ? String(reg.CODIGO_POSTAL) : null,
        CONTACTO:              reg.CONTACTO ? String(reg.CONTACTO) : null,
        TELEFONO_CONTACTO:     reg.TELEFONO_CONTACTO ? String(reg.TELEFONO_CONTACTO) : null,
        EMAIL_CONTACTO:        reg.EMAIL_CONTACTO ? String(reg.EMAIL_CONTACTO) : null,
        NOTAS_AL_CLIENTE:      reg.NOTAS_AL_CLIENTE ? String(reg.NOTAS_AL_CLIENTE) : null
      };
    });

    // 5. Insertar/actualizar en PostgreSQL (almacenamiento primario).
    // Upsert por llave FOLIO_CITA-AGENCIA-FECHA_CAPTURA.
    await postgresService.upsertCitas(registrosFormateados);

    // 6. Retornar respuesta exitosa
    return res.status(200).json({
      ok: true,
      mensaje: "Citas insertadas correctamente",
      registros_insertados: registros.length
    });

  } catch (error) {
    error.publicMessage = "Error interno al procesar e insertar las citas en la base de datos";
    return next(error);
  }
}

/**
 * Consulta las citas de un vehículo, de una fecha en adelante.
 * No devuelve teléfonos, correo ni placas: quien consulta solo necesita reconocer la cita.
 */
async function consultarCitas(req, res, next) {
  try {
    const serie = String(req.query.serie || '').trim().toUpperCase();
    const desde = String(req.query.desde || '');
    if (!SERIE_REGEX.test(serie)) {
      return res.status(400).json({ ok: false, mensaje: "Parámetro inválido: serie" });
    }
    if (!esFechaValida(desde)) {
      return res.status(400).json({ ok: false, mensaje: "Parámetro inválido: desde. Debe ser una fecha real YYYY-MM-DD" });
    }

    const citas = await postgresService.buscarCitasPorSerie(serie, desde);
    return res.status(200).json({ ok: true, citas });
  } catch (error) {
    error.publicMessage = "Error interno al consultar las citas en la base de datos";
    return next(error);
  }
}

module.exports = {
  crearCitas,
  consultarCitas,
  esFechaValida,
  deduplicarLote,
  MAX_REGISTROS
};
