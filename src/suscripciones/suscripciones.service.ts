import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { DeclararPagoDto } from './dto/declarar-pago.dto.js';

@Injectable()
export class SuscripcionesService {
  private readonly logger = new Logger(SuscripcionesService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Lista todos los planes comerciales activos
   */
  async listarPlanes() {
    return this.prisma.planSuscripcion.findMany({
      where: { activo: true },
      orderBy: { precioDolares: 'asc' },
    });
  }

  /**
   * Sincroniza en base de datos cualquier suscripción ACTIVA del usuario cuya fecha expiraEn ya haya vencido.
   */
  async sincronizarVencimientosUsuario(usuarioId: string): Promise<void> {
    const ahora = new Date();
    await this.prisma.suscripcionUsuario.updateMany({
      where: {
        usuarioId,
        estado: 'ACTIVA',
        expiraEn: { lte: ahora },
      },
      data: {
        estado: 'VENCIDA',
      },
    });
  }

  /**
   * Consulta la suscripción real del usuario autenticado (activa, pendiente de pago o vencida),
   * sincronizando vencimientos en BD y calculando recomendación de renovación a 5 días según nivel de plan.
   */
  async obtenerMiSuscripcion(usuarioId: string) {
    await this.sincronizarVencimientosUsuario(usuarioId);

    const ahora = new Date();
    const incluirRelaciones = {
      plan: true,
      transacciones: {
        orderBy: { creadoEn: 'desc' as const },
        take: 1,
      },
    };

    // Prioridad: 1) ACTIVA vigente, 2) PENDIENTE_PAGO, 3) última VENCIDA o CANCELADA
    let suscripcion = await this.prisma.suscripcionUsuario.findFirst({
      where: {
        usuarioId,
        estado: 'ACTIVA',
        expiraEn: { gt: ahora },
      },
      include: incluirRelaciones,
      orderBy: { expiraEn: 'desc' },
    });

    if (!suscripcion) {
      suscripcion = await this.prisma.suscripcionUsuario.findFirst({
        where: {
          usuarioId,
          estado: 'PENDIENTE_PAGO',
        },
        include: incluirRelaciones,
        orderBy: { creadoEn: 'desc' },
      });
    }

    if (!suscripcion) {
      suscripcion = await this.prisma.suscripcionUsuario.findFirst({
        where: {
          usuarioId,
          estado: { in: ['VENCIDA', 'CANCELADA'] },
        },
        include: incluirRelaciones,
        orderBy: { expiraEn: 'desc' },
      });
    }

    if (!suscripcion) {
      return {
        usuarioId,
        tieneSuscripcionActiva: false,
        planId: 'PLAN_GRATUITO',
        nombrePlan: 'Plan de Diagnóstico Gratuito',
        estado: 'GRATUITO',
        iniciaEn: null,
        expiraEn: null,
        esVigente: false,
        diasRestantes: 0,
        horasRestantes: 0,
        accesoSimuladores: false,
        accesoAnaliticaAvanzada: false,
        limitePreguntas: 20,
        preguntasConsumidas: 0,
        simuladoresConsumidos: 0,
        puedeRenovar: false,
        puedeActualizar: true,
        tienePlanMasAvanzado: true,
        mostrarAvisoRenovacion5Dias: false,
        plan: null,
      };
    }

    const precioPlanActual = Number(suscripcion.plan.precioDolares);
    const esPlanGratuito = precioPlanActual === 0;
    const diferenciaMs = Math.max(0, suscripcion.expiraEn.getTime() - ahora.getTime());
    const horasRestantes = Math.floor(diferenciaMs / (1000 * 60 * 60));
    const diasRestantes = Math.floor(diferenciaMs / (1000 * 60 * 60 * 24));
    const esVigenteReal = suscripcion.estado === 'ACTIVA' && diferenciaMs > 0;

    // Determinar si existe un plan activo más avanzado (mayor precio) que el actual
    const planMasAlto = await this.prisma.planSuscripcion.findFirst({
      where: { activo: true },
      orderBy: { precioDolares: 'desc' },
      select: { precioDolares: true },
    });
    const precioMaximo = planMasAlto ? Number(planMasAlto.precioDolares) : precioPlanActual;
    const tienePlanMasAvanzado = precioMaximo > precioPlanActual;

    // Para el frontend: una prueba gratuita activa mantiene estado GRATUITO mientras está vigente
    // y pasa a VENCIDA cuando expira (3 días). Un plan de pago vigente tiene estado ACTIVA.
    const estadoRespuesta =
      esVigenteReal && esPlanGratuito ? 'GRATUITO' : suscripcion.estado;

    const esProVigente = esVigenteReal && !esPlanGratuito;
    const mostrarAvisoRenovacion5Dias = esProVigente && diasRestantes <= 5;

    let recomendacionRenovacion: string | null = null;
    if (mostrarAvisoRenovacion5Dias) {
      recomendacionRenovacion = tienePlanMasAvanzado
        ? `Tu plan (${suscripcion.plan.nombre}) vence en ${diasRestantes} día(s). Te recomendamos renovar tu suscripción o pasarte a un plan más avanzado.`
        : `Tu plan (${suscripcion.plan.nombre}) vence en ${diasRestantes} día(s). Te recomendamos renovar tu plan para continuar sin interrupciones.`;
    } else if (suscripcion.estado === 'VENCIDA') {
      recomendacionRenovacion =
        'Tu período de suscripción o prueba ha finalizado. Renueva tu plan o compra uno nuevo para volver a acceder.';
    }

    const ultimaTransaccion = suscripcion.transacciones[0] || null;

    return {
      usuarioId,
      tieneSuscripcionActiva: esVigenteReal,
      suscripcionId: suscripcion.id,
      planId: String(suscripcion.plan.id),
      nombrePlan: suscripcion.plan.nombre,
      estado: estadoRespuesta,
      iniciaEn: suscripcion.iniciaEn.toISOString(),
      expiraEn: suscripcion.expiraEn.toISOString(),
      esVigente: esProVigente,
      diasRestantes: esVigenteReal ? diasRestantes : 0,
      horasRestantes: esVigenteReal ? horasRestantes : 0,
      accesoSimuladores: esProVigente && suscripcion.plan.accesoSimuladoresIlimitados,
      accesoAnaliticaAvanzada: esProVigente && suscripcion.plan.accesoAnaliticaAvanzada,
      limitePreguntas: esProVigente ? -1 : (suscripcion.plan.limitePreguntasGratis ?? 20),
      preguntasConsumidas: suscripcion.preguntasGratisConsumidas,
      simuladoresConsumidos: suscripcion.simuladoresGratisConsumidos,
      puedeRenovar: suscripcion.estado === 'VENCIDA' || mostrarAvisoRenovacion5Dias,
      puedeActualizar: tienePlanMasAvanzado,
      precioDolares: precioPlanActual,
      tienePlanMasAvanzado,
      mostrarAvisoRenovacion5Dias,
      recomendacionRenovacion,
      referenciaComprobante: ultimaTransaccion?.numeroComprobanteReferencia || undefined,
      fechaSolicitudPago: ultimaTransaccion?.fechaPagoDeclarada?.toISOString() || undefined,
      plan: {
        id: suscripcion.plan.id,
        nombre: suscripcion.plan.nombre,
        precioDolares: precioPlanActual,
        accesoSimuladoresIlimitados: suscripcion.plan.accesoSimuladoresIlimitados,
        accesoAnaliticaAvanzada: suscripcion.plan.accesoAnaliticaAvanzada,
      },
      consumoGratuito: {
        preguntasConsumidas: suscripcion.preguntasGratisConsumidas,
        limitePreguntasGratis: suscripcion.plan.limitePreguntasGratis,
        simuladoresConsumidos: suscripcion.simuladoresGratisConsumidos,
      },
      ultimoComprobante: ultimaTransaccion,
    };
  }

  /**
   * Verifica en el servidor que el estudiante no tenga su prueba/suscripción vencida antes de usar
   * recursos protegidos (práctica o simuladores). Personal administrativo siempre tiene acceso.
   */
  async verificarAccesoEstudiante(
    usuarioId: string,
    requierePlanPro = false,
  ): Promise<void> {
    const rolesUsuario = await this.prisma.usuarioRol.findMany({
      where: { usuarioId },
      include: { rol: true },
    });
    const esAdmin = rolesUsuario.some((ur) =>
      ['SUPERADMIN', 'TESORERIA', 'ADMINISTRADOR_ACADEMICO'].includes(
        String(ur.rol.nombre).toUpperCase(),
      ),
    );
    if (esAdmin) return;

    const estadoSub = await this.obtenerMiSuscripcion(usuarioId);
    if (estadoSub.estado === 'VENCIDA' || estadoSub.estado === 'CANCELADA') {
      throw new ForbiddenException({
        codigo: 'SUSCRIPCION_VENCIDA',
        mensaje:
          'Tu período de prueba o suscripción ha finalizado. Renueva tu plan o adquiere uno nuevo para continuar.',
      });
    }

    if (estadoSub.estado === 'PENDIENTE_PAGO') {
      throw new ForbiddenException({
        codigo: 'PLAN_REQUERIDO',
        mensaje:
          'Tu comprobante de pago está en validación por Tesorería. Tu acceso se habilitará al ser aprobado.',
      });
    }

    if (requierePlanPro && !estadoSub.accesoSimuladores) {
      throw new ForbiddenException({
        codigo: 'PLAN_REQUERIDO',
        mensaje:
          'Los simuladores completos requieren un Plan Pro vigente. Actualiza o renueva tu suscripción.',
      });
    }
  }

  /**
   * Registra un comprobante de transferencia bancaria para verificación de tesorería
   */
  async declararPago(dto: DeclararPagoDto, usuarioId: string) {
    const planIdNum = Number(dto.planId);
    const plan = await this.prisma.planSuscripcion.findFirst({
      where: {
        OR: [
          ...(isNaN(planIdNum) ? [] : [{ id: planIdNum }]),
          { nombre: { equals: String(dto.planId).trim(), mode: 'insensitive' } },
        ],
      },
    });

    if (!plan) {
      throw new NotFoundException('El plan seleccionado no existe');
    }

    const comprobanteExistente = await this.prisma.transaccionPago.findUnique({
      where: {
        numeroComprobanteReferencia: dto.numeroComprobanteReferencia.trim(),
      },
    });

    if (comprobanteExistente) {
      throw new ConflictException(
        'Este número de comprobante o referencia ya ha sido registrado previamente',
      );
    }

    // Buscar o crear suscripción pendiente de pago
    let suscripcion = await this.prisma.suscripcionUsuario.findFirst({
      where: {
        usuarioId,
        planId: plan.id,
        estado: 'PENDIENTE_PAGO',
      },
    });

    if (!suscripcion) {
      const expiraEn = new Date();
      expiraEn.setDate(expiraEn.getDate() + plan.duracionDiasVigencia);

      suscripcion = await this.prisma.suscripcionUsuario.create({
        data: {
          usuarioId,
          planId: plan.id,
          estado: 'PENDIENTE_PAGO',
          iniciaEn: new Date(),
          expiraEn,
        },
      });
    }

    const nombreEntidad = dto.entidadBancariaOrigen.trim();
    const bancoDb = await this.prisma.bancoCooperativa.findFirst({
      where: {
        nombre: { equals: nombreEntidad, mode: 'insensitive' },
      },
    });

    const transaccion = await this.prisma.transaccionPago.create({
      data: {
        suscripcionUsuarioId: suscripcion.id,
        usuarioPagadorId: usuarioId,
        bancoCooperativaId: bancoDb?.id || null,
        entidadBancariaOrigen: nombreEntidad,
        numeroComprobanteReferencia: dto.numeroComprobanteReferencia.trim(),
        montoDolares: new Prisma.Decimal(dto.montoDolares),
        urlFotoComprobante: dto.urlFotoComprobante?.trim() || null,
        estado: 'PENDIENTE_VERIFICACION',
        fechaPagoDeclarada: new Date(),
      },
    });

    return {
      mensaje:
        'Tu comprobante ha sido registrado con éxito. El equipo de tesorería validará tu pago en menos de 2 horas.',
      transaccionId: transaccion.id,
      estado: transaccion.estado,
    };
  }

  /**
   * Listar bancos y cooperativas disponibles (activos) para combos de transferencias
   */
  async listarBancosCooperativas() {
    return this.prisma.bancoCooperativa.findMany({
      where: { activo: true },
      orderBy: { nombre: 'asc' },
      select: {
        id: true,
        nombre: true,
        tipo: true,
      },
    });
  }
}
