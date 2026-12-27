import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { RegistrarEventoDto, RegistrarVisitaDto } from './dto/index.js';

export type TipoDispositivo = 'escritorio' | 'movil' | 'tablet';

const RUTAS_EXCLUIDAS_PROSPECTOS = ['/admin', '/auth'];

function esRutaOfertaPublica(ruta: string): boolean {
  const normalizada = (ruta || '').toLowerCase().trim();
  return !RUTAS_EXCLUIDAS_PROSPECTOS.some((prefijo) =>
    normalizada.startsWith(prefijo),
  );
}

@Injectable()
export class AnaliticaService {
  constructor(private readonly prisma: PrismaService) {}

  async registrarVisita(dto: RegistrarVisitaDto) {
    const fechaRegistro = dto.fechaIso ? new Date(dto.fechaIso) : new Date();
    const fechaValida = Number.isNaN(fechaRegistro.getTime())
      ? new Date()
      : fechaRegistro;

    const creada = await this.prisma.analiticaVisita.create({
      data: {
        ruta: dto.ruta.slice(0, 500),
        titulo: (dto.titulo || '').slice(0, 300),
        referente: (dto.referente || 'Directo / Marcadores').slice(0, 500),
        dispositivo: dto.dispositivo || 'escritorio',
        tipoUsuario: dto.tipoUsuario || 'prospecto_anonimo',
        usuarioId: dto.usuarioId || null,
        sesionId: dto.sesionId.slice(0, 120),
        visitanteId: dto.visitanteId.slice(0, 120),
        esNuevoVisitante: dto.esNuevoVisitante ?? false,
        utmSource: dto.origenCampana?.utmSource || null,
        utmMedium: dto.origenCampana?.utmMedium || null,
        utmCampaign: dto.origenCampana?.utmCampaign || null,
        utmTerm: dto.origenCampana?.utmTerm || null,
        utmContent: dto.origenCampana?.utmContent || null,
        duracionSegundos: dto.duracionSegundos ?? null,
        creadoEn: fechaValida,
      },
    });

    return { id: creada.id };
  }

  async registrarEvento(dto: RegistrarEventoDto) {
    const fechaRegistro = dto.fechaIso ? new Date(dto.fechaIso) : new Date();
    const fechaValida = Number.isNaN(fechaRegistro.getTime())
      ? new Date()
      : fechaRegistro;

    const creado = await this.prisma.analiticaEvento.create({
      data: {
        categoria: dto.categoria,
        accion: dto.accion.slice(0, 160),
        etiqueta: dto.etiqueta ? dto.etiqueta.slice(0, 250) : null,
        valor: dto.valor ?? null,
        ruta: dto.ruta.slice(0, 500),
        tipoUsuario: dto.tipoUsuario || 'prospecto_anonimo',
        sesionId: dto.sesionId.slice(0, 120),
        visitanteId: dto.visitanteId ? dto.visitanteId.slice(0, 120) : null,
        metadata: dto.metadata
          ? (dto.metadata as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        creadoEn: fechaValida,
      },
    });

    return { id: creado.id };
  }

  async obtenerResumen(rangoDias: number = 30) {
    const diasSeguros = Math.min(Math.max(Math.round(rangoDias || 30), 1), 365);
    const fechaLimite = new Date();
    fechaLimite.setHours(0, 0, 0, 0);
    if (diasSeguros > 1) {
      fechaLimite.setDate(fechaLimite.getDate() - (diasSeguros - 1));
    }

    const [visitas, eventos] = await Promise.all([
      this.prisma.analiticaVisita.findMany({
        where: { creadoEn: { gte: fechaLimite } },
        orderBy: { creadoEn: 'desc' },
        take: 10000,
      }),
      this.prisma.analiticaEvento.findMany({
        where: { creadoEn: { gte: fechaLimite } },
        orderBy: { creadoEn: 'desc' },
        take: 10000,
      }),
    ]);

    const visitasPublicas = visitas.filter(
      (v) =>
        v.tipoUsuario !== 'administrador' && esRutaOfertaPublica(v.ruta),
    );

    const totalVisitas = visitasPublicas.length;
    const visitantesUnicosSet = new Set(
      visitasPublicas.map((v) => v.visitanteId),
    );
    const totalVisitantesUnicos = visitantesUnicosSet.size;

    // Prospecto Anónimo real: visitante ÚNICO sin sesión que exploró páginas públicas de oferta
    // (excluye /admin/* y /auth/* para que los administradores iniciando sesión no inflen la métrica).
    const prospectosUnicosSet = new Set(
      visitasPublicas
        .filter((v) => v.tipoUsuario === 'prospecto_anonimo')
        .map((v) => v.visitanteId),
    );
    const totalProspectosAnonimos = prospectosUnicosSet.size;

    const estudiantesUnicosSet = new Set(
      visitasPublicas
        .filter((v) => v.tipoUsuario === 'estudiante')
        .map((v) => v.visitanteId),
    );
    const totalEstudiantes = estudiantesUnicosSet.size;

    const eventosReales = eventos.filter(
      (e) => e.tipoUsuario !== 'administrador',
    );

    const eventosConversion = eventosReales.filter(
      (e) =>
        e.categoria === 'conversion' ||
        e.accion.toLowerCase().includes('whatsapp') ||
        e.accion.toLowerCase().includes('registro') ||
        e.accion.toLowerCase().includes('simulador'),
    );
    const totalConversiones = eventosConversion.length;

    const totalContactosWhatsapp = eventosReales.filter((e) =>
      e.accion.toLowerCase().includes('whatsapp'),
    ).length;

    const tasaConversion =
      totalVisitas > 0
        ? Number(((totalConversiones / totalVisitas) * 100).toFixed(1))
        : 0;

    // Páginas más vistas (públicas)
    const contadorPaginas = new Map<
      string,
      { titulo: string; vistas: number }
    >();
    for (const v of visitasPublicas) {
      const actual = contadorPaginas.get(v.ruta) || {
        titulo: v.titulo || v.ruta,
        vistas: 0,
      };
      actual.vistas += 1;
      contadorPaginas.set(v.ruta, actual);
    }

    const paginasMasVistas = Array.from(contadorPaginas.entries())
      .map(([ruta, data]) => ({
        ruta,
        titulo: data.titulo,
        vistas: data.vistas,
        porcentaje:
          totalVisitas > 0 ? Math.round((data.vistas / totalVisitas) * 100) : 0,
      }))
      .sort((a, b) => b.vistas - a.vistas)
      .slice(0, 8);

    // Interés por carrera
    const eventosCarrera = eventosReales.filter(
      (e) => e.categoria === 'carrera',
    );
    const totalInteresCarrera = eventosCarrera.length;
    const contadorCarreras = new Map<string, number>([
      ['Medicina Humana', 0],
      ['Odontología', 0],
      ['Enfermería', 0],
    ]);

    for (const e of eventosCarrera) {
      const nombre = (e.etiqueta || e.accion).toLowerCase();
      if (nombre.includes('medicina')) {
        contadorCarreras.set(
          'Medicina Humana',
          (contadorCarreras.get('Medicina Humana') || 0) + 1,
        );
      } else if (nombre.includes('odonto')) {
        contadorCarreras.set(
          'Odontología',
          (contadorCarreras.get('Odontología') || 0) + 1,
        );
      } else if (nombre.includes('enfermer')) {
        contadorCarreras.set(
          'Enfermería',
          (contadorCarreras.get('Enfermería') || 0) + 1,
        );
      }
    }

    const carrerasInteres = Array.from(contadorCarreras.entries()).map(
      ([nombre, clics]) => ({
        id: nombre.toLowerCase().replace(/\s+/g, '-'),
        nombre,
        clics,
        porcentaje:
          totalInteresCarrera > 0
            ? Math.round((clics / totalInteresCarrera) * 100)
            : 0,
      }),
    );

    // Fuentes de tráfico
    const contadorFuentes = new Map<string, number>();
    for (const v of visitasPublicas) {
      let f = 'Directo / Navegador';
      const refLower = (v.referente || '').toLowerCase();
      if (v.utmSource) {
        f = `Campaña (${v.utmSource})`;
      } else if (refLower.includes('google')) {
        f = 'Google (Búsqueda Orgánica)';
      } else if (
        refLower.includes('facebook') ||
        refLower.includes('instagram')
      ) {
        f = 'Redes Sociales (Meta)';
      } else if (
        refLower.includes('whatsapp') ||
        refLower.includes('wa.me')
      ) {
        f = 'WhatsApp';
      } else if (
        v.referente !== 'Directo / Marcadores' &&
        v.referente.trim() !== ''
      ) {
        f = 'Referidos externos';
      }
      contadorFuentes.set(f, (contadorFuentes.get(f) || 0) + 1);
    }

    const fuentesTrafico = Array.from(contadorFuentes.entries())
      .map(([fuente, visitasCount]) => ({
        fuente,
        visitas: visitasCount,
        porcentaje:
          totalVisitas > 0
            ? Math.round((visitasCount / totalVisitas) * 100)
            : 0,
      }))
      .sort((a, b) => b.visitas - a.visitas);

    // Dispositivos
    const contadorDisp: Record<TipoDispositivo, number> = {
      movil: 0,
      escritorio: 0,
      tablet: 0,
    };
    for (const v of visitasPublicas) {
      const disp =
        v.dispositivo === 'movil' || v.dispositivo === 'tablet'
          ? v.dispositivo
          : 'escritorio';
      contadorDisp[disp] += 1;
    }

    const dispositivos = (
      ['movil', 'escritorio', 'tablet'] as TipoDispositivo[]
    ).map((tipo) => ({
      tipo,
      total: contadorDisp[tipo],
      porcentaje:
        totalVisitas > 0
          ? Math.round((contadorDisp[tipo] / totalVisitas) * 100)
          : 0,
    }));

    // Visitas por día (solo públicas)
    const diasGrafico = Math.min(diasSeguros, 14);
    const hoy = new Date();
    const visitasPorDia: Array<{
      fecha: string;
      totalVisitas: number;
      visitantesUnicos: number;
    }> = [];

    for (let i = diasGrafico - 1; i >= 0; i--) {
      const fecha = new Date(hoy);
      fecha.setDate(hoy.getDate() - i);
      const strFecha = fecha.toISOString().split('T')[0];

      const delDia = visitasPublicas.filter((v) =>
        v.creadoEn.toISOString().startsWith(strFecha),
      );
      const unicos = new Set(delDia.map((v) => v.visitanteId));

      visitasPorDia.push({
        fecha: strFecha,
        totalVisitas: delDia.length,
        visitantesUnicos: unicos.size,
      });
    }

    const ultimasVisitas = visitas.slice(0, 50).map((v) => ({
      id: v.id,
      ruta: v.ruta,
      titulo: v.titulo,
      referente: v.referente,
      dispositivo: v.dispositivo,
      tipoUsuario: v.tipoUsuario,
      usuarioId: v.usuarioId ?? undefined,
      sesionId: v.sesionId,
      visitanteId: v.visitanteId,
      esNuevoVisitante: v.esNuevoVisitante,
      fechaIso: v.creadoEn.toISOString(),
      duracionSegundos: v.duracionSegundos ?? undefined,
    }));

    const ultimosEventos = eventos.slice(0, 50).map((e) => ({
      id: e.id,
      categoria: e.categoria,
      accion: e.accion,
      etiqueta: e.etiqueta ?? undefined,
      valor: e.valor ?? undefined,
      ruta: e.ruta,
      tipoUsuario: e.tipoUsuario,
      sesionId: e.sesionId,
      fechaIso: e.creadoEn.toISOString(),
      metadata:
        e.metadata && typeof e.metadata === 'object'
          ? (e.metadata as Record<string, unknown>)
          : undefined,
    }));

    return {
      totalVisitas,
      totalVisitantesUnicos,
      totalProspectosAnonimos,
      totalEstudiantes,
      totalConversiones,
      totalContactosWhatsapp,
      tasaConversion,
      paginasMasVistas,
      carrerasInteres,
      fuentesTrafico,
      dispositivos,
      visitasPorDia,
      ultimosEventos,
      ultimasVisitas,
    };
  }

  async exportarVisitasCsv(): Promise<string> {
    const visitas = await this.prisma.analiticaVisita.findMany({
      orderBy: { creadoEn: 'desc' },
      take: 5000,
    });

    const encabezados = [
      'ID',
      'Fecha',
      'Ruta',
      'Título',
      'Tipo Usuario',
      'Dispositivo',
      'Referente',
      'Sesión ID',
      'Visitante ID',
    ];
    const filas = visitas.map((v) => [
      `"${v.id}"`,
      `"${v.creadoEn.toISOString()}"`,
      `"${v.ruta.replace(/"/g, '""')}"`,
      `"${(v.titulo || '').replace(/"/g, '""')}"`,
      `"${v.tipoUsuario}"`,
      `"${v.dispositivo}"`,
      `"${(v.referente || '').replace(/"/g, '""')}"`,
      `"${v.sesionId}"`,
      `"${v.visitanteId}"`,
    ]);

    return [encabezados.join(','), ...filas.map((f) => f.join(','))].join('\n');
  }

  async limpiarRegistros() {
    const [visitasEliminadas, eventosEliminados] = await Promise.all([
      this.prisma.analiticaVisita.deleteMany({}),
      this.prisma.analiticaEvento.deleteMany({}),
    ]);

    return {
      visitasEliminadas: visitasEliminadas.count,
      eventosEliminados: eventosEliminados.count,
    };
  }
}
