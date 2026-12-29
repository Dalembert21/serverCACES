import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import {
  DificultadPregunta,
  EstadoPago,
  EstadoPregunta,
  Prisma,
  RolNombre,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { validarClaveSegura } from '../common/index.js';
import {
  ActivarPlanProDto,
  ActualizarAreaDto,
  ActualizarBancoCooperativaDto,
  ActualizarDepartamentoDto,
  ActualizarEstadoPreguntaDto,
  ActualizarEstudianteAdminDto,
  ActualizarPlanDto,
  ActualizarPreguntaAdminDto,
  ActualizarProgramaDto,
  ActualizarSubmoduloDto,
  ActualizarTrabajadorDto,
  CrearAreaDto,
  CrearBancoCooperativaDto,
  CrearDepartamentoDto,
  CrearEstudianteAdminDto,
  CrearPlanDto,
  CrearPreguntaAdminDto,
  CrearProgramaDto,
  CrearSubmoduloDto,
  CrearTrabajadorDto,
  RechazarPagoDto,
} from './dto/index.js';

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resuelve los nombres completos o correos de una lista de IDs de usuario para auditoría humana
   */
  private async obtenerMapaNombresUsuarios(ids: (string | null | undefined)[]) {
    const idsValidos = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
    if (!idsValidos.length) return new Map<string, string>();
    const usuarios = await this.prisma.usuario.findMany({
      where: { id: { in: idsValidos } },
      select: { id: true, nombreCompleto: true, correo: true },
    });
    return new Map(usuarios.map((u) => [u.id, u.nombreCompleto || u.correo]));
  }

  // ============================================================================
  // 1. GESTIÓN DE ESTUDIANTES (AUDITORÍA, DETALLE, EDICIÓN Y SUSPENSIÓN)
  // ============================================================================

  /**
   * Lista estudiantes registrados con estado de su suscripción y último comprobante
   */
  async listarEstudiantes() {
    const usuarios = await this.prisma.usuario.findMany({
      where: {
        roles: {
          some: {
            rol: {
              nombre: RolNombre.ESTUDIANTE,
            },
          },
        },
      },
      include: {
        suscripciones: {
          include: {
            plan: true,
            transacciones: {
              orderBy: { creadoEn: 'desc' },
              take: 1,
            },
          },
          orderBy: { expiraEn: 'desc' },
          take: 1,
        },
      },
      orderBy: { creadoEn: 'desc' },
    });

    return usuarios.map((u) => {
      const sub = u.suscripciones[0];
      const esPro =
        sub && sub.estado === 'ACTIVA' && Number(sub.plan?.precioDolares ?? 0) > 0;
      const estadoPlan: 'gratuito' | 'mensual_pro' | 'vencido' = esPro
        ? 'mensual_pro'
        : sub?.estado === 'VENCIDA'
        ? 'vencido'
        : 'gratuito';

      const trans = sub?.transacciones[0];
      const comprobanteUltimoPago = trans
        ? {
            id: trans.id,
            banco: trans.entidadBancariaOrigen,
            numeroReferencia: trans.numeroComprobanteReferencia,
            monto: trans.montoDolares,
            estado: trans.estado,
            fecha: trans.fechaPagoDeclarada.toISOString().split('T')[0],
          }
        : undefined;

      const nombresDivididos = u.nombreCompleto.split(' ');
      const primerNombre = u.nombre || nombresDivididos[0] || 'Estudiante';
      const apellidos = u.apellido || nombresDivididos.slice(1).join(' ') || '';

      return {
        id: u.id,
        cedula: u.cedula || 'Sin registrar',
        nombre: primerNombre,
        apellido: apellidos,
        nombreCompleto: u.nombreCompleto,
        correo: u.correo,
        telefonoContacto: u.telefonoContacto || null,
        programaId: u.programaActivoId || 'prog-medicina',
        programaTitulo: 'Medicina Humana CACES',
        activo: u.activo,
        estadoPlan,
        fechaRegistro: u.creadoEn.toISOString().split('T')[0],
        fechaVencimientoPro: sub?.expiraEn?.toISOString().split('T')[0],
        comprobanteUltimoPago,
      };
    });
  }

  /**
   * Obtiene el perfil profundo de un estudiante con historial académico y de transacciones
   */
  async obtenerEstudiantePorId(id: string) {
    const estudiante = await this.prisma.usuario.findFirst({
      where: {
        id,
        roles: {
          some: { rol: { nombre: RolNombre.ESTUDIANTE } },
        },
      },
      include: {
        suscripciones: {
          include: {
            plan: true,
            transacciones: { orderBy: { creadoEn: 'desc' } },
          },
          orderBy: { expiraEn: 'desc' },
        },
        intentos: {
          include: {
            resultado: true,
            configuracionSimulador: true,
          },
          orderBy: { creadoEn: 'desc' },
          take: 10,
        },
      },
    });

    if (!estudiante) {
      throw new NotFoundException('Estudiante no encontrado en el sistema');
    }

    const sub = estudiante.suscripciones[0];
    const esPro =
      sub && sub.estado === 'ACTIVA' && Number(sub.plan?.precioDolares ?? 0) > 0;
    const estadoPlan = esPro
      ? 'mensual_pro'
      : sub?.estado === 'VENCIDA'
      ? 'vencido'
      : 'gratuito';

    const intentosConResultado = estudiante.intentos.filter((i) => i.resultado);
    const promedioCalificacion =
      intentosConResultado.length > 0
        ? Number(
            (
              intentosConResultado.reduce(
                (acc, curr) => acc + (curr.resultado?.calificacionSobreCien || 0),
                0,
              ) / intentosConResultado.length
            ).toFixed(2),
          )
        : 0;

    return {
      id: estudiante.id,
      cedula: estudiante.cedula || 'Sin registrar',
      nombre: estudiante.nombre,
      apellido: estudiante.apellido,
      nombreCompleto: estudiante.nombreCompleto,
      correo: estudiante.correo,
      telefonoContacto: estudiante.telefonoContacto,
      programaActivoId: estudiante.programaActivoId,
      activo: estudiante.activo,
      correoVerificado: estudiante.correoVerificado,
      proveedorAuth: estudiante.proveedorAuth,
      fechaRegistro: estudiante.creadoEn.toISOString(),
      estadoPlan,
      suscripcionActiva: sub
        ? {
            id: sub.id,
            planNombre: sub.plan.nombre,
            estado: sub.estado,
            iniciaEn: sub.iniciaEn.toISOString(),
            expiraEn: sub.expiraEn.toISOString(),
            preguntasConsumidas: sub.preguntasGratisConsumidas,
            simuladoresConsumidos: sub.simuladoresGratisConsumidos,
          }
        : null,
      historialTransacciones:
        sub?.transacciones.map((t) => ({
          id: t.id,
          banco: t.entidadBancariaOrigen,
          comprobante: t.numeroComprobanteReferencia,
          monto: t.montoDolares,
          estado: t.estado,
          fotoUrl: t.urlFotoComprobante,
          fecha: t.creadoEn.toISOString(),
        })) || [],
      estadisticasSimulacros: {
        totalIntentos: estudiante.intentos.length,
        promedioCalificacion,
        ultimosIntentos: estudiante.intentos.map((i) => ({
          id: i.id,
          titulo: i.configuracionSimulador?.titulo || 'Práctica Libre',
          calificacion: i.resultado?.calificacionSobreCien ?? null,
          aprobado: i.resultado?.aprobado ?? false,
          fecha: i.fechaInicio.toISOString(),
        })),
      },
    };
  }

  /**
   * Registro directo de estudiante desde el panel de Superadmin con plan inicial
   */
  async crearEstudiante(dto: CrearEstudianteAdminDto) {
    const correoLimpio = dto.correo.toLowerCase().trim();
    const cedulaLimpia = dto.cedula.trim();

    const existeUsuario = await this.prisma.usuario.findFirst({
      where: {
        OR: [
          { correo: { equals: correoLimpio, mode: 'insensitive' } },
          { cedula: cedulaLimpia },
        ],
      },
    });

    if (existeUsuario) {
      if (existeUsuario.correo.toLowerCase() === correoLimpio) {
        throw new ConflictException(
          'El correo electrónico ya se encuentra registrado por otro usuario',
        );
      }
      throw new ConflictException(
        'El número de cédula ingresado ya pertenece a otro usuario registrado',
      );
    }

    const rolEstudiante = await this.prisma.rol.findUnique({
      where: { nombre: RolNombre.ESTUDIANTE },
    });

    if (!rolEstudiante) {
      throw new BadRequestException(
        'El rol de estudiante no se encuentra configurado en la base de datos',
      );
    }

    const progStr = String(dto.programaId || '').trim();
    const progNum = Number(progStr);
    const programa = await this.prisma.programaAcademico.findFirst({
      where: {
        OR: [
          ...(isNaN(progNum) ? [] : [{ id: progNum }]),
          { nombre: { equals: progStr, mode: 'insensitive' } },
          { nombre: { contains: progStr.replace(/^(prog-|caces-)/i, ''), mode: 'insensitive' } },
        ],
      },
    });
    const programaActivoId = programa?.id || null;

    const passwordPlano =
      dto.password?.trim() || `Caces${Math.floor(1000 + Math.random() * 9000)}!`;
    const salt = await bcrypt.genSalt(10);
    const contrasenaHash = await bcrypt.hash(passwordPlano, salt);

    const nombreCompleto = `${dto.nombre.trim()} ${dto.apellido.trim()}`;

    const planStr = String(dto.planId || '').trim();
    const planNum = Number(planStr);
    let planDb = await this.prisma.planSuscripcion.findFirst({
      where: {
        OR: [
          ...(isNaN(planNum) ? [] : [{ id: planNum }]),
          { nombre: { contains: planStr, mode: 'insensitive' } },
        ],
      },
    });
    if (!planDb) {
      planDb = await this.prisma.planSuscripcion.findFirst({
        where: { precioDolares: 0 },
        orderBy: { id: 'asc' },
      });
    }

    const esPlanPro = planDb
      ? Number(planDb.precioDolares) > 0
      : planStr.toUpperCase().includes('PRO');
    const diasVigencia =
      dto.diasVigencia || (planDb?.duracionDiasVigencia ?? (esPlanPro ? 30 : 365));

    const expiraEn = new Date();
    expiraEn.setDate(expiraEn.getDate() + diasVigencia);

    const estudianteCreado = await this.prisma.$transaction(async (tx) => {
      const nuevo = await tx.usuario.create({
        data: {
          correo: correoLimpio,
          cedula: cedulaLimpia,
          nombre: dto.nombre.trim(),
          apellido: dto.apellido.trim(),
          nombreCompleto,
          telefonoContacto: dto.telefonoContacto?.trim() || null,
          contrasenaHash,
          programaActivoId,
          proveedorAuth: 'local',
          correoVerificado: true,
          activo: true,
        },
      });

      await tx.usuarioRol.create({
        data: {
          usuarioId: nuevo.id,
          rolId: rolEstudiante.id,
        },
      });

      if (planDb) {
        await tx.suscripcionUsuario.create({
          data: {
            usuarioId: nuevo.id,
            planId: planDb.id,
            estado: 'ACTIVA',
            iniciaEn: new Date(),
            expiraEn,
            preguntasGratisConsumidas: 0,
            simuladoresGratisConsumidos: 0,
          },
        });
      }

      return nuevo;
    });

    return {
      mensaje: 'Estudiante registrado correctamente en el sistema',
      estudiante: {
        id: estudianteCreado.id,
        cedula: estudianteCreado.cedula,
        nombre: estudianteCreado.nombre,
        apellido: estudianteCreado.apellido,
        nombreCompleto: estudianteCreado.nombreCompleto,
        correo: estudianteCreado.correo,
        programaActivoId: estudianteCreado.programaActivoId,
        planAsignado: planDb?.nombre || (esPlanPro ? 'Suscripción Pro' : 'Plan Demostración Gratuito'),
        diasVigencia,
        fechaExpiracion: expiraEn.toISOString(),
      },
      credencialesAcceso: {
        identificador: estudianteCreado.correo,
        passwordProvisional: passwordPlano,
      },
    };
  }

  /**
   * Actualiza datos personales o académicos de un estudiante desde soporte/administración
   */
  async actualizarEstudiante(id: string, dto: ActualizarEstudianteAdminDto) {
    const estudiante = await this.prisma.usuario.findFirst({
      where: {
        id,
        roles: { some: { rol: { nombre: RolNombre.ESTUDIANTE } } },
      },
    });

    if (!estudiante) {
      throw new NotFoundException('Estudiante no encontrado');
    }

    if (
      dto.correo &&
      dto.correo.toLowerCase().trim() !== estudiante.correo.toLowerCase().trim()
    ) {
      throw new BadRequestException(
        'El correo electrónico es un identificador único de la cuenta y no puede modificarse.',
      );
    }

    if (dto.cedula && dto.cedula.trim() !== estudiante.cedula) {
      const existeCedula = await this.prisma.usuario.findFirst({
        where: {
          cedula: dto.cedula.trim(),
          id: { not: id },
        },
      });
      if (existeCedula) {
        throw new ConflictException(
          'El número de cédula ingresado ya pertenece a otro usuario registrado',
        );
      }
    }

    const data: any = {};
    if (dto.nombre !== undefined) data.nombre = dto.nombre.trim();
    if (dto.apellido !== undefined) data.apellido = dto.apellido.trim();
    if (dto.nombre || dto.apellido) {
      const n = dto.nombre?.trim() || estudiante.nombre || '';
      const a = dto.apellido?.trim() || estudiante.apellido || '';
      data.nombreCompleto = `${n} ${a}`.trim();
    }
    if (dto.cedula !== undefined) data.cedula = dto.cedula.trim();
    if (dto.telefonoContacto !== undefined)
      data.telefonoContacto = dto.telefonoContacto.trim();
    if (dto.programaActivoId !== undefined) {
      const progNum = Number(dto.programaActivoId);
      if (!isNaN(progNum)) {
        data.programaActivoId = progNum;
      } else {
        const prog = await this.prisma.programaAcademico.findFirst({
          where: { nombre: { equals: String(dto.programaActivoId).trim(), mode: 'insensitive' } },
        });
        if (prog) data.programaActivoId = prog.id;
      }
    }
    if (dto.activo !== undefined) data.activo = dto.activo;

    await this.prisma.usuario.update({
      where: { id },
      data,
    });

    return this.obtenerEstudiantePorId(id);
  }

  /**
   * Alterna el estado activo / suspendido de un estudiante
   */
  async alternarEstadoEstudiante(id: string) {
    const estudiante = await this.prisma.usuario.findFirst({
      where: {
        id,
        roles: { some: { rol: { nombre: RolNombre.ESTUDIANTE } } },
      },
    });

    if (!estudiante) {
      throw new NotFoundException('Estudiante no encontrado');
    }

    const nuevoEstado = !estudiante.activo;
    await this.prisma.usuario.update({
      where: { id },
      data: { activo: nuevoEstado },
    });

    return {
      mensaje: `Estudiante ${nuevoEstado ? 'activado' : 'suspendido'} exitosamente`,
      id,
      activo: nuevoEstado,
    };
  }

  /**
   * Activa manualmente el plan Pro para un estudiante (beca o activación directa)
   */
  async activarPlanProEstudiante(
    estudianteId: string,
    param: number | ActivarPlanProDto = 30,
    operadorId?: string,
  ) {
    const diasVigencia = typeof param === 'number' ? param : (param?.diasVigencia ?? 30);
    const dto = typeof param === 'object' ? param : undefined;

    const estudiante = await this.prisma.usuario.findUnique({
      where: { id: estudianteId },
    });

    if (!estudiante) {
      throw new NotFoundException('Estudiante no encontrado');
    }

    const expiraEn = new Date();
    expiraEn.setDate(expiraEn.getDate() + diasVigencia);

    const planPro = await this.prisma.planSuscripcion.findFirst({
      where: { precioDolares: { gt: 0 } },
      orderBy: { precioDolares: 'asc' },
    });

    if (!planPro) {
      throw new BadRequestException(
        'No existe un plan Pro configurado en la base de datos',
      );
    }

    const suscripcion = await this.prisma.suscripcionUsuario.create({
      data: {
        usuarioId: estudiante.id,
        planId: planPro.id,
        estado: 'ACTIVA',
        iniciaEn: new Date(),
        expiraEn,
      },
    });

    // Si se enviaron datos de pago o comprobante, registrar la transacción como aprobada
    if (dto?.banco || dto?.numeroReferencia) {
      const nombreEntidad = (dto.banco || 'Transferencia Bancaria Directa').trim();
      const bancoDb = await this.prisma.bancoCooperativa.findFirst({
        where: {
          nombre: { equals: nombreEntidad, mode: 'insensitive' },
        },
      });

      const ref = dto.numeroReferencia?.trim() || `ACT-DIRECTA-${Date.now().toString().slice(-6)}`;
      await this.prisma.transaccionPago.create({
        data: {
          suscripcionUsuarioId: suscripcion.id,
          usuarioPagadorId: estudiante.id,
          bancoCooperativaId: bancoDb?.id || null,
          entidadBancariaOrigen: nombreEntidad,
          numeroComprobanteReferencia: ref,
          montoDolares: dto.monto !== undefined ? new Prisma.Decimal(dto.monto) : planPro.precioDolares,
          estado: 'APROBADA',
          administradorAprobadorId: operadorId || null,
          fechaPagoDeclarada: new Date(),
        },
      });
    }

    return {
      mensaje: `Plan Pro activado exitosamente para ${estudiante.nombreCompleto} por ${diasVigencia} días.`,
      suscripcionId: suscripcion.id,
      expiraEn: suscripcion.expiraEn,
    };
  }

  // ============================================================================
  // 2. TESORERÍA, RECAUDACIÓN Y APROBACIÓN DE COMPROBANTES DE PAGO
  // ============================================================================

  /**
   * Lista todos los pagos y comprobantes bancarios declarados por estudiantes
   */
  async listarPagos(estado?: EstadoPago, termino?: string) {
    const where: any = {};

    if (estado) {
      where.estado = estado;
    }

    if (termino && termino.trim()) {
      const busqueda = termino.trim();
      where.OR = [
        { numeroComprobanteReferencia: { contains: busqueda, mode: 'insensitive' } },
        { entidadBancariaOrigen: { contains: busqueda, mode: 'insensitive' } },
        {
          usuarioPagador: {
            OR: [
              { nombreCompleto: { contains: busqueda, mode: 'insensitive' } },
              { correo: { contains: busqueda, mode: 'insensitive' } },
              { cedula: { contains: busqueda, mode: 'insensitive' } },
            ],
          },
        },
      ];
    }

    const transacciones = await this.prisma.transaccionPago.findMany({
      where,
      include: {
        usuarioPagador: true,
        administradorAprobador: true,
        suscripcion: {
          include: { plan: true },
        },
      },
      orderBy: { creadoEn: 'desc' },
    });

    return transacciones.map((t) => ({
      id: t.id,
      estudianteId: t.usuarioPagadorId,
      estudianteNombre: t.usuarioPagador.nombreCompleto,
      estudianteCorreo: t.usuarioPagador.correo,
      estudianteCedula: t.usuarioPagador.cedula || 'Sin registrar',
      planId: t.suscripcion.planId,
      planNombre: t.suscripcion.plan.nombre,
      montoDolares: Number(t.montoDolares),
      entidadBancariaOrigen: t.entidadBancariaOrigen,
      numeroComprobanteReferencia: t.numeroComprobanteReferencia,
      urlFotoComprobante: t.urlFotoComprobante,
      estado: t.estado,
      aprobadorNombre: t.administradorAprobador?.nombreCompleto || null,
      motivoObservacion: t.motivoObservacionAdmin || null,
      fechaPagoDeclarada: t.fechaPagoDeclarada.toISOString(),
      fechaRegistro: t.creadoEn.toISOString(),
    }));
  }

  /**
   * Consulta el detalle completo de un comprobante de pago
   */
  async obtenerPagoPorId(id: string) {
    const transaccion = await this.prisma.transaccionPago.findUnique({
      where: { id },
      include: {
        usuarioPagador: true,
        administradorAprobador: true,
        suscripcion: {
          include: { plan: true },
        },
      },
    });

    if (!transaccion) {
      throw new NotFoundException('Comprobante de pago no encontrado');
    }

    return {
      id: transaccion.id,
      estudiante: {
        id: transaccion.usuarioPagador.id,
        nombreCompleto: transaccion.usuarioPagador.nombreCompleto,
        correo: transaccion.usuarioPagador.correo,
        cedula: transaccion.usuarioPagador.cedula,
        telefono: transaccion.usuarioPagador.telefonoContacto,
      },
      plan: {
        id: transaccion.suscripcion.plan.id,
        nombre: transaccion.suscripcion.plan.nombre,
        precioOficial: Number(transaccion.suscripcion.plan.precioDolares),
        duracionDias: transaccion.suscripcion.plan.duracionDiasVigencia,
      },
      montoDeclarado: Number(transaccion.montoDolares),
      entidadBancariaOrigen: transaccion.entidadBancariaOrigen,
      numeroComprobanteReferencia: transaccion.numeroComprobanteReferencia,
      urlFotoComprobante: transaccion.urlFotoComprobante,
      estado: transaccion.estado,
      aprobadoPor: transaccion.administradorAprobador?.nombreCompleto || null,
      motivoObservacion: transaccion.motivoObservacionAdmin || null,
      fechaDeclarada: transaccion.fechaPagoDeclarada.toISOString(),
      fechaCreacion: transaccion.creadoEn.toISOString(),
    };
  }

  /**
   * Aprueba un pago bancario, cambia el estado a APROBADA y activa la membresía Pro del estudiante
   */
  async aprobarPago(transaccionId: string, adminId: string) {
    const transaccion = await this.prisma.transaccionPago.findUnique({
      where: { id: transaccionId },
      include: {
        suscripcion: {
          include: { plan: true },
        },
        usuarioPagador: true,
      },
    });

    if (!transaccion) {
      throw new NotFoundException('Transacción de pago no encontrada');
    }

    if (transaccion.estado === 'APROBADA') {
      throw new ConflictException(
        'Esta transacción ya se encuentra aprobada y la suscripción está vigente',
      );
    }

    const plan = transaccion.suscripcion.plan;
    const ahora = new Date();

    // Si el estudiante renueva anticipadamente (ej. faltando 5 días), conservar los días restantes
    // sumando la nueva vigencia a partir de su fecha de expiración actual.
    const suscripcionActivaPrevia = await this.prisma.suscripcionUsuario.findFirst({
      where: {
        usuarioId: transaccion.usuarioPagadorId,
        estado: 'ACTIVA',
        expiraEn: { gt: ahora },
        id: { not: transaccion.suscripcionUsuarioId },
      },
      include: { plan: true },
      orderBy: { expiraEn: 'desc' },
    });

    const esRenovacionConDiasRestantes =
      suscripcionActivaPrevia && Number(suscripcionActivaPrevia.plan.precioDolares) > 0;
    const fechaBase = esRenovacionConDiasRestantes
      ? new Date(suscripcionActivaPrevia.expiraEn)
      : new Date(ahora);

    const expiraEn = new Date(fechaBase);
    expiraEn.setDate(expiraEn.getDate() + (plan.duracionDiasVigencia || 30));

    await this.prisma.$transaction(async (tx) => {
      await tx.transaccionPago.update({
        where: { id: transaccionId },
        data: {
          estado: 'APROBADA',
          administradorAprobadorId: adminId,
          motivoObservacionAdmin: null,
        },
      });

      // Cerrar suscripciones activas previas para mantener una sola suscripción activa vigente
      await tx.suscripcionUsuario.updateMany({
        where: {
          usuarioId: transaccion.usuarioPagadorId,
          estado: 'ACTIVA',
          id: { not: transaccion.suscripcionUsuarioId },
        },
        data: {
          estado: 'VENCIDA',
        },
      });

      await tx.suscripcionUsuario.update({
        where: { id: transaccion.suscripcionUsuarioId },
        data: {
          estado: 'ACTIVA',
          iniciaEn: ahora,
          expiraEn,
        },
      });
    });

    this.logger.log(
      `Pago aprobado por ${adminId} para estudiante ${transaccion.usuarioPagador.correo} ($${Number(transaccion.montoDolares)} USD)`,
    );

    return {
      mensaje: `Pago de $${Number(transaccion.montoDolares)} USD aprobado exitosamente para ${transaccion.usuarioPagador.nombreCompleto}`,
      transaccionId,
      suscripcionId: transaccion.suscripcionUsuarioId,
      expiraEn: expiraEn.toISOString(),
      estado: 'APROBADA',
    };
  }

  /**
   * Rechaza un comprobante bancario por inconsistencia o monto erróneo
   */
  async rechazarPago(transaccionId: string, motivo: string, adminId: string) {
    const transaccion = await this.prisma.transaccionPago.findUnique({
      where: { id: transaccionId },
      include: { usuarioPagador: true },
    });

    if (!transaccion) {
      throw new NotFoundException('Transacción de pago no encontrada');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.transaccionPago.update({
        where: { id: transaccionId },
        data: {
          estado: 'RECHAZADA',
          administradorAprobadorId: adminId,
          motivoObservacionAdmin: motivo,
        },
      });

      await tx.suscripcionUsuario.update({
        where: { id: transaccion.suscripcionUsuarioId },
        data: {
          estado: 'CANCELADA',
        },
      });
    });

    this.logger.warn(
      `Pago rechazado por ${adminId} a estudiante ${transaccion.usuarioPagador.correo}. Motivo: ${motivo}`,
    );

    return {
      mensaje: `Comprobante rechazado correctamente para ${transaccion.usuarioPagador.nombreCompleto}`,
      transaccionId,
      motivo,
      estado: 'RECHAZADA',
    };
  }

  // ============================================================================
  // 3. CRUD COMPLETO DEL BANCO DE PREGUNTAS Y AUDITORÍA DOCENTE
  // ============================================================================

  /**
   * Sube una imagen optimizada a Supabase Storage y devuelve su URL pública.
   * No guarda binarios en PostgreSQL para mantener la BD rápida y liviana.
   */
  async subirImagenPregunta(
    archivo: {
      buffer: Buffer;
      mimetype: string;
      originalname: string;
      size: number;
    },
    carpeta?: string,
  ) {
    const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    const bucket = (
      process.env.SUPABASE_STORAGE_BUCKET?.trim() || 'preguntas-imagenes'
    ).replace(/[^a-zA-Z0-9_-]/g, '');

    if (!supabaseUrl || !serviceRoleKey) {
      throw new ServiceUnavailableException(
        'Falta configurar SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en el servidor para subir imágenes a Supabase Storage.',
      );
    }

    const tiposPermitidos: Record<string, string> = {
      'image/webp': 'webp',
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/gif': 'gif',
    };

    const extension = tiposPermitidos[archivo.mimetype?.toLowerCase()];
    if (!extension) {
      throw new BadRequestException(
        'Formato de imagen no permitido. Usa WebP, PNG, JPG o GIF.',
      );
    }

    const maxBytes = 5 * 1024 * 1024;
    if (archivo.size > maxBytes) {
      throw new BadRequestException('La imagen no puede superar los 5 MB.');
    }

    const carpetaLimpia =
      carpeta === 'retroalimentacion' ? 'retroalimentacion' : 'enunciados';
    const nombreArchivo = `${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`;
    const rutaObjeto = `${carpetaLimpia}/${nombreArchivo}`;

    const endpointUpload = `${supabaseUrl}/storage/v1/object/${bucket}/${rutaObjeto}`;
    const respuesta = await fetch(endpointUpload, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        apikey: serviceRoleKey,
        'Content-Type': archivo.mimetype,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'x-upsert': 'false',
      },
      body: new Uint8Array(archivo.buffer),
    });

    if (!respuesta.ok) {
      const detalle = await respuesta.text().catch(() => '');
      this.logger.error(
        `Error al subir imagen a Supabase Storage (${respuesta.status}): ${detalle}`,
      );
      throw new ServiceUnavailableException(
        `No se pudo guardar la imagen en Supabase Storage (HTTP ${respuesta.status}). Verifica que el bucket público "${bucket}" exista.`,
      );
    }

    const urlPublica = `${supabaseUrl}/storage/v1/object/public/${bucket}/${rutaObjeto}`;
    return {
      url: urlPublica,
      path: rutaObjeto,
      bucket,
      tamanoBytes: archivo.size,
      contentType: archivo.mimetype,
    };
  }

  /**
   * Crea una nueva pregunta con su versión 1, opciones de respuesta y bibliografía
   */
  async crearPregunta(dto: CrearPreguntaAdminDto, creadorId: string) {
    // 1. Validar submódulo académico obligatorio
    let submodulo: any = null;
    if (dto.submoduloId) {
      submodulo = await this.prisma.submoduloAcademico.findUnique({
        where: { id: dto.submoduloId },
        include: { programa: true },
      });
      if (!submodulo) {
        throw new NotFoundException(
          `Submódulo académico con ID "${dto.submoduloId}" no encontrado`,
        );
      }
      if (!submodulo.activo) {
        throw new BadRequestException(
          `No se puede asociar una pregunta a un submódulo inactivo ("${submodulo.nombre}")`,
        );
      }
    } else if (!dto.codigoSubarea) {
      throw new BadRequestException('El submódulo académico es obligatorio para crear la pregunta');
    }

    // 2. Resolver subárea CACES si se proporciona
    let subarea: any = null;
    if (dto.codigoSubarea) {
      subarea = await this.prisma.subareaCompetencia.findFirst({
        where: {
          OR: [{ id: dto.codigoSubarea }, { codigoOficial: dto.codigoSubarea }],
        },
      });
      if (!subarea && !submodulo) {
        throw new NotFoundException(
          `Subárea/Competencia con código "${dto.codigoSubarea}" no encontrada en el catálogo CACES`,
        );
      }
    }

    const prefijo = submodulo
      ? `${(submodulo.programa?.nombre || 'MOD').slice(0, 3).toUpperCase()}-${submodulo.nombre.slice(0, 4).toUpperCase().replace(/\s+/g, '')}`
      : (dto.codigoSubarea || 'PREG').toUpperCase();
    const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase();
    const codigoPublico = `PREG-${prefijo}-${Date.now().toString().slice(-4)}${randomSuffix}`;

    return this.prisma.$transaction(async (tx) => {
      const pregunta = await tx.pregunta.create({
        data: {
          submoduloId: submodulo?.id || null,
          subareaCompetenciaId: subarea?.id || null,
          codigoPublico,
          creadorId,
        },
      });

      const version = await tx.preguntaVersion.create({
        data: {
          preguntaId: pregunta.id,
          numeroVersion: 1,
          enunciado: dto.enunciado,
          explicacionPedagogica: dto.explicacionPedagogica,
          imagenRetroalimentacionUrl: dto.imagenRetroalimentacionUrl?.trim() || null,
          imagenRetroalimentacionDesc: dto.imagenRetroalimentacionDesc?.trim() || null,
          dificultad: (dto.dificultad as DificultadPregunta) || 'MEDIA',
          estado: dto.estado === 'PUBLICADA' ? 'PUBLICADA' : 'BORRADOR',
          ...(dto.estado === 'PUBLICADA'
            ? { revisorId: creadorId, fechaRevision: new Date() }
            : {}),
        },
      });

      for (const op of dto.opciones) {
        await tx.preguntaOpcion.create({
          data: {
            preguntaVersionId: version.id,
            letra: op.letra,
            texto: op.texto,
            esCorrecta: op.esCorrecta,
            justificacion: op.justificacion || null,
          },
        });
      }

      if (dto.referenciaOficial) {
        await tx.preguntaReferencia.create({
          data: {
            preguntaVersionId: version.id,
            fuenteOficial: 'CACES / Guías MSP Oficiales',
            tituloPublicacion: dto.referenciaOficial,
            anioPublicacion: new Date().getFullYear(),
          },
        });
      }

      if (dto.imagenUrl) {
        await tx.activoMultimedia.create({
          data: {
            preguntaVersionId: version.id,
            urlAlmacenamiento: dto.imagenUrl.trim(),
            descripcionAccesible:
              dto.descripcionImagen?.trim() || 'Imagen clínica o recurso de evaluación adjunto',
            tipoActivo: (dto.tipoMultimedia as any) || 'OTRO',
          },
        });
      }

      return {
        mensaje: 'Pregunta creada exitosamente en el banco de evaluación',
        preguntaId: pregunta.id,
        codigoPublico: pregunta.codigoPublico,
        versionId: version.id,
      };
    });
  }

  /**
   * Obtiene el detalle completo de una pregunta con todas sus opciones y metadatos
   */
  async obtenerPreguntaPorId(id: string) {
    const pregunta = await this.prisma.pregunta.findFirst({
      where: { OR: [{ id }, { codigoPublico: id }] },
      include: {
        submodulo: {
          include: { programa: true },
        },
        subarea: {
          include: {
            areaAcademica: {
              include: {
                temarioVersion: {
                  include: { programa: true },
                },
              },
            },
          },
        },
        creador: true,
        versiones: {
          orderBy: { numeroVersion: 'desc' },
          include: {
            opciones: true,
            referencias: true,
            activosMultimedia: true,
            revisor: true,
          },
        },
      },
    });

    if (!pregunta) {
      throw new NotFoundException('Pregunta no encontrada');
    }

    const v = pregunta.versiones[0];
    const multimedia = v?.activosMultimedia?.[0];
    return {
      id: pregunta.id,
      codigoPublico: pregunta.codigoPublico,
      submoduloId: pregunta.submoduloId,
      submoduloNombre: pregunta.submodulo?.nombre || null,
      programa:
        pregunta.submodulo?.programa?.nombre ||
        pregunta.subarea?.areaAcademica?.temarioVersion?.programa?.nombre ||
        'General',
      programaId:
        pregunta.submodulo?.programaAcademicoId ||
        pregunta.subarea?.areaAcademica?.temarioVersion?.programaAcademicoId ||
        null,
      areaId: pregunta.subarea?.areaAcademicaId || null,
      areaNombre: pregunta.subarea?.areaAcademica?.nombre || null,
      subareaId: pregunta.subarea?.id || null,
      subareaCodigo: pregunta.subarea?.codigoOficial || null,
      subareaNombre: pregunta.subarea?.nombre || null,
      creadorNombre: pregunta.creador?.nombreCompleto || 'Docente',
      enunciado: v?.enunciado ?? '',
      explicacionPedagogica: v?.explicacionPedagogica ?? '',
      imagenRetroalimentacionUrl: v?.imagenRetroalimentacionUrl || null,
      imagenRetroalimentacionDesc: v?.imagenRetroalimentacionDesc || null,
      dificultad: v?.dificultad ?? 'MEDIA',
      estadoRevision: v?.estado ?? 'BORRADOR',
      revisorNombre: v?.revisor?.nombreCompleto || null,
      fechaRevision: v?.fechaRevision || null,
      imagenUrl: multimedia?.urlAlmacenamiento || null,
      descripcionImagen: multimedia?.descripcionAccesible || null,
      tipoMultimedia: multimedia?.tipoActivo || null,
      opciones:
        v?.opciones.map((o) => ({
          id: o.id,
          letra: o.letra,
          texto: o.texto,
          esCorrecta: o.esCorrecta,
          justificacion: o.justificacion,
        })) ?? [],
      referencia: v?.referencias[0]?.tituloPublicacion || null,
      referenciaOficial: v?.referencias[0]?.tituloPublicacion || null,
      creadoEn: pregunta.creadoEn.toISOString(),
    };
  }

  /**
   * Actualiza el contenido pedagógico, enunciado u opciones de una pregunta existente
   */
  async actualizarPregunta(
    id: string,
    dto: ActualizarPreguntaAdminDto,
    revisorId?: string,
  ) {
    const pregunta = await this.prisma.pregunta.findFirst({
      where: { OR: [{ id }, { codigoPublico: id }] },
      include: {
        versiones: {
          orderBy: { numeroVersion: 'desc' },
          take: 1,
          include: { opciones: true, referencias: true },
        },
      },
    });

    if (!pregunta) {
      throw new NotFoundException('Pregunta no encontrada');
    }

    const versionActual = pregunta.versiones[0];
    if (!versionActual) {
      throw new NotFoundException('Versión de pregunta no encontrada');
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.submoduloId) {
        const submodulo = await tx.submoduloAcademico.findUnique({
          where: { id: dto.submoduloId },
        });
        if (!submodulo) {
          throw new NotFoundException(
            `Submódulo académico con ID "${dto.submoduloId}" no encontrado`,
          );
        }
        if (!submodulo.activo) {
          throw new BadRequestException(
            `No se puede asociar una pregunta a un submódulo inactivo ("${submodulo.nombre}")`,
          );
        }
        await tx.pregunta.update({
          where: { id: pregunta.id },
          data: { submoduloId: submodulo.id },
        });
      }

      if (dto.codigoSubarea) {
        const subarea = await tx.subareaCompetencia.findFirst({
          where: {
            OR: [
              { id: dto.codigoSubarea },
              { codigoOficial: dto.codigoSubarea },
            ],
          },
        });
        if (subarea) {
          await tx.pregunta.update({
            where: { id: pregunta.id },
            data: { subareaCompetenciaId: subarea.id },
          });
        }
      }

      const nuevaDataVersion: any = {};
      if (dto.enunciado !== undefined)
        nuevaDataVersion.enunciado = dto.enunciado;
      if (dto.explicacionPedagogica !== undefined)
        nuevaDataVersion.explicacionPedagogica = dto.explicacionPedagogica;
      if (dto.imagenRetroalimentacionUrl !== undefined)
        nuevaDataVersion.imagenRetroalimentacionUrl =
          dto.imagenRetroalimentacionUrl.trim() || null;
      if (dto.imagenRetroalimentacionDesc !== undefined)
        nuevaDataVersion.imagenRetroalimentacionDesc =
          dto.imagenRetroalimentacionDesc.trim() || null;
      if (dto.dificultad !== undefined)
        nuevaDataVersion.dificultad = dto.dificultad;
      if (dto.estado !== undefined) nuevaDataVersion.estado = dto.estado;
      if (revisorId) {
        nuevaDataVersion.revisorId = revisorId;
        nuevaDataVersion.fechaRevision = new Date();
      }

      if (Object.keys(nuevaDataVersion).length > 0) {
        await tx.preguntaVersion.update({
          where: { id: versionActual.id },
          data: nuevaDataVersion,
        });
      }

      if (dto.opciones && dto.opciones.length > 0) {
        await tx.preguntaOpcion.deleteMany({
          where: { preguntaVersionId: versionActual.id },
        });
        for (const op of dto.opciones) {
          await tx.preguntaOpcion.create({
            data: {
              preguntaVersionId: versionActual.id,
              letra: op.letra,
              texto: op.texto,
              esCorrecta: op.esCorrecta,
              justificacion: op.justificacion || null,
            },
          });
        }
      }

      if (dto.referenciaOficial !== undefined) {
        const refLimpia = dto.referenciaOficial?.trim() || '';
        if (!refLimpia) {
          await tx.preguntaReferencia.deleteMany({
            where: { preguntaVersionId: versionActual.id },
          });
        } else {
          const refExistente = versionActual.referencias[0];
          if (refExistente) {
            await tx.preguntaReferencia.update({
              where: { id: refExistente.id },
              data: { tituloPublicacion: refLimpia },
            });
          } else {
            await tx.preguntaReferencia.create({
              data: {
                preguntaVersionId: versionActual.id,
                fuenteOficial: 'CACES Oficial',
                tituloPublicacion: refLimpia,
                anioPublicacion: new Date().getFullYear(),
              },
            });
          }
        }
      }

      if (dto.imagenUrl !== undefined) {
        if (!dto.imagenUrl) {
          await tx.activoMultimedia.deleteMany({
            where: { preguntaVersionId: versionActual.id },
          });
        } else {
          const multimediaExistente = await tx.activoMultimedia.findFirst({
            where: { preguntaVersionId: versionActual.id },
          });

          if (multimediaExistente) {
            await tx.activoMultimedia.update({
              where: { id: multimediaExistente.id },
              data: {
                urlAlmacenamiento: dto.imagenUrl.trim(),
                descripcionAccesible:
                  dto.descripcionImagen?.trim() || multimediaExistente.descripcionAccesible,
                tipoActivo: (dto.tipoMultimedia as any) || multimediaExistente.tipoActivo,
              },
            });
          } else {
            await tx.activoMultimedia.create({
              data: {
                preguntaVersionId: versionActual.id,
                urlAlmacenamiento: dto.imagenUrl.trim(),
                descripcionAccesible:
                  dto.descripcionImagen?.trim() || 'Imagen clínica o recurso de evaluación adjunto',
                tipoActivo: (dto.tipoMultimedia as any) || 'OTRO',
              },
            });
          }
        }
      }

      return {
        mensaje: 'Pregunta actualizada exitosamente',
        preguntaId: pregunta.id,
      };
    });
  }

  /**
   * Elimina una pregunta o la marca como RETIRADA si ya cuenta con historial en simulacros
   */
  async eliminarPregunta(id: string) {
    const pregunta = await this.prisma.pregunta.findFirst({
      where: { OR: [{ id }, { codigoPublico: id }] },
      include: {
        versiones: {
          include: {
            respuestas: { take: 1 },
          },
        },
      },
    });

    if (!pregunta) {
      throw new NotFoundException('Pregunta no encontrada');
    }

    const tieneRespuestas = pregunta.versiones.some(
      (v) => v.respuestas.length > 0,
    );

    if (tieneRespuestas) {
      const ultimaVersion = pregunta.versiones[0];
      if (ultimaVersion) {
        await this.prisma.preguntaVersion.update({
          where: { id: ultimaVersion.id },
          data: { estado: 'BORRADOR' },
        });
      }
      return {
        mensaje:
          'La pregunta cuenta con intentos históricos de examen; ha sido pasada a BORRADOR para preservar la integridad de las calificaciones.',
        accion: 'BORRADOR',
        preguntaId: pregunta.id,
      };
    }

    await this.prisma.pregunta.delete({
      where: { id: pregunta.id },
    });

    return {
      mensaje: 'Pregunta eliminada exitosamente del banco de datos.',
      accion: 'ELIMINADA',
      preguntaId: pregunta.id,
    };
  }

  /**
   * Lista banco completo de preguntas con soporte para filtros de programa, submodulo, área, subárea, estado y búsqueda
   */
  async listarPreguntasAdmin(filtros?: {
    programaId?: string;
    submoduloId?: string;
    areaId?: string;
    subareaId?: string;
    estado?: EstadoPregunta;
    termino?: string;
  }) {
    const where: any = {};

    if (filtros?.submoduloId) {
      where.submoduloId = filtros.submoduloId;
    } else if (filtros?.subareaId) {
      where.OR = [
        { subareaCompetenciaId: filtros.subareaId },
        { subarea: { codigoOficial: filtros.subareaId } },
      ];
    } else if (filtros?.areaId) {
      where.subarea = { areaAcademicaId: filtros.areaId };
    } else if (filtros?.programaId) {
      const progLimpio = filtros.programaId.trim();
      const progNum = Number(progLimpio);
      where.OR = [
        {
          submodulo: {
            OR: [
              ...(isNaN(progNum) ? [] : [{ programaAcademicoId: progNum }]),
              { programa: { nombre: { equals: progLimpio, mode: 'insensitive' } } },
            ],
          },
        },
        {
          subarea: {
            areaAcademica: {
              temarioVersion: {
                programa: {
                  OR: [
                    ...(isNaN(progNum) ? [] : [{ id: progNum }]),
                    { nombre: { equals: progLimpio, mode: 'insensitive' } },
                  ],
                },
              },
            },
          },
        },
      ];
    }

    if (filtros?.estado) {
      where.versiones = {
        some: { estado: filtros.estado },
      };
    }

    if (filtros?.termino) {
      const term = filtros.termino.trim();
      where.AND = [
        {
          OR: [
            { codigoPublico: { contains: term, mode: 'insensitive' } },
            {
              versiones: {
                some: { enunciado: { contains: term, mode: 'insensitive' } },
              },
            },
          ],
        },
      ];
    }

    const preguntas = await this.prisma.pregunta.findMany({
      where,
      include: {
        creador: {
          select: { id: true, nombreCompleto: true, correo: true },
        },
        submodulo: {
          include: { programa: true },
        },
        subarea: {
          include: {
            areaAcademica: {
              include: {
                temarioVersion: {
                  include: { programa: true },
                },
              },
            },
          },
        },
        versiones: {
          orderBy: { numeroVersion: 'desc' },
          take: 1,
          include: {
            opciones: true,
            referencias: true,
            activosMultimedia: true,
            revisor: true,
          },
        },
      },
      orderBy: { creadoEn: 'desc' },
    });

    const userMap = await this.obtenerMapaNombresUsuarios(preguntas.map((p) => p.modificadoPorId));

    return preguntas.map((p) => {
      const v = p.versiones[0];
      const multimedia = v?.activosMultimedia?.[0];
      const modificadoPorNombre = p.modificadoPorId ? userMap.get(p.modificadoPorId) || null : null;
      const modificadoTexto = modificadoPorNombre
        ? `Modificado por ${modificadoPorNombre}`
        : 'Sin modificaciones';

      return {
        id: p.id,
        codigoPublico: p.codigoPublico,
        submoduloId: p.submoduloId,
        submoduloNombre: p.submodulo?.nombre || null,
        submoduloActivo: p.submodulo?.activo ?? true,
        programaId:
          p.submodulo?.programaAcademicoId ||
          p.subarea?.areaAcademica?.temarioVersion?.programaAcademicoId ||
          null,
        programaNombre:
          p.submodulo?.programa?.nombre ||
          p.subarea?.areaAcademica?.temarioVersion?.programa?.nombre ||
          'General',
        programaActivo:
          p.submodulo?.programa?.activo ??
          p.subarea?.areaAcademica?.temarioVersion?.programa?.activo ??
          true,
        creadoPorId: p.creadorId,
        creadorNombre: p.creador?.nombreCompleto || p.creador?.correo || 'Docente',
        creadoEn: p.creadoEn,
        modificadoPorId: p.modificadoPorId,
        modificadoPorNombre,
        modificadoTexto,
        modificadoEn: p.modificadoPorId ? p.actualizadoEn : null,
        areaId: p.subarea?.areaAcademicaId || null,
        areaNombre: p.subarea?.areaAcademica?.nombre || null,
        subareaCodigo: p.subarea?.codigoOficial || null,
        subareaNombre: p.subarea?.nombre || null,
        enunciado: v?.enunciado ?? '',
        explicacionPedagogica: v?.explicacionPedagogica ?? '',
        imagenRetroalimentacionUrl: v?.imagenRetroalimentacionUrl || null,
        imagenRetroalimentacionDesc: v?.imagenRetroalimentacionDesc || null,
        dificultad: v?.dificultad ?? 'MEDIA',
        estadoRevision: v?.estado ?? 'BORRADOR',
        revisorNombre: v?.revisor?.nombreCompleto || null,
        fechaRevision: v?.fechaRevision || null,
        tieneImagen: !!multimedia,
        imagenUrl: multimedia?.urlAlmacenamiento || null,
        descripcionImagen: multimedia?.descripcionAccesible || null,
        tipoMultimedia: multimedia?.tipoActivo || null,
        referencia: v?.referencias?.[0]?.tituloPublicacion || null,
        referenciaOficial: v?.referencias?.[0]?.tituloPublicacion || null,
        bibliografiaOficial: v?.referencias?.[0]?.tituloPublicacion || null,
        opciones:
          v?.opciones.map((o) => ({
            id: o.id,
            letra: o.letra,
            texto: o.texto,
            esCorrecta: o.esCorrecta,
            justificacion: o.justificacion,
          })) ?? [],
      };
    });
  }

  /**
   * Consulta el árbol completo de estructura académica (Programas -> Áreas -> Subáreas)
   */
  async listarEstructuraAcademica(programaId?: string) {
    const wherePrograma: any = { activo: true };
    if (programaId) {
      const prog = programaId.trim();
      const progNum = Number(prog);
      wherePrograma.OR = [
        ...(isNaN(progNum) ? [] : [{ id: progNum }]),
        { nombre: { equals: prog, mode: 'insensitive' } },
        { nombre: { contains: prog.replace(/^(prog-|caces-)/i, ''), mode: 'insensitive' } },
      ];
    }

    const programas = await this.prisma.programaAcademico.findMany({
      where: wherePrograma,
      include: {
        versionesTemarios: {
          where: { activo: true },
          include: {
            areas: {
              include: {
                subareasCompetencias: {
                  include: {
                    _count: {
                      select: { preguntas: true },
                    },
                  },
                },
              },
              orderBy: { nombre: 'asc' },
            },
          },
          orderBy: { fechaInicioVigencia: 'desc' },
          take: 1,
        },
      },
      orderBy: { creadoEn: 'asc' },
    });

    return programas.map((prog) => {
      const temario = prog.versionesTemarios[0];
      const areas = (temario?.areas || []).map((area) => ({
        id: area.id,
        nombre: area.nombre,
        pesoPorcentual: area.pesoPorcentual,
        subareas: area.subareasCompetencias.map((sub) => ({
          id: sub.id,
          codigoOficial: sub.codigoOficial,
          nombre: sub.nombre,
          descripcion: sub.descripcion,
          totalPreguntas: sub._count.preguntas,
        })),
      }));

      return {
        programaId: prog.id,
        nombrePrograma: prog.nombre,
        totalAreas: areas.length,
        areas,
      };
    });
  }

  /**
   * Cambia el estado de revisión de una pregunta (APROBADA, PUBLICADA, OBSERVADA)
   */
  async actualizarEstadoPregunta(
    preguntaId: string,
    nuevoEstado: string,
    revisorId?: string,
  ) {
    const ultimaVersion = await this.prisma.preguntaVersion.findFirst({
      where: { preguntaId },
      orderBy: { numeroVersion: 'desc' },
    });

    if (!ultimaVersion) {
      throw new NotFoundException('Versión de pregunta no encontrada');
    }

    const versionActualizada = await this.prisma.preguntaVersion.update({
      where: { id: ultimaVersion.id },
      data: {
        estado: nuevoEstado as any,
        revisorId: revisorId || null,
        fechaRevision: new Date(),
      },
    });

    return {
      mensaje: `Pregunta actualizada a estado: ${nuevoEstado}`,
      versionId: versionActualizada.id,
      estado: versionActualizada.estado,
    };
  }

  // ============================================================================
  // 4. CRUD DE PLANES DE SUSCRIPCIÓN COMERCIAL
  // ============================================================================

  /**
   * Lista todos los planes comerciales para administración
   */
  async listarPlanesAdmin() {
    return this.prisma.planSuscripcion.findMany({
      include: {
        _count: {
          select: { suscripciones: true },
        },
      },
      orderBy: { precioDolares: 'asc' },
    });
  }

  /**
   * Consulta el detalle de un plan comercial
   */
  async obtenerPlanAdmin(id: string | number) {
    const numId = Number(id);
    const plan = await this.prisma.planSuscripcion.findFirst({
      where: {
        OR: [
          ...(isNaN(numId) ? [] : [{ id: numId }]),
          { nombre: { equals: String(id).trim(), mode: 'insensitive' } },
        ],
      },
      include: {
        _count: {
          select: { suscripciones: true },
        },
      },
    });
    if (!plan) throw new NotFoundException('Plan comercial no encontrado');
    return plan;
  }

  /**
   * Crea un nuevo plan comercial de suscripción
   */
  async crearPlan(dto: CrearPlanDto) {
    const numId = dto.id ? Number(dto.id) : undefined;
    if (numId !== undefined) {
      const existe = await this.prisma.planSuscripcion.findUnique({
        where: { id: numId },
      });
      if (existe) {
        throw new ConflictException(
          `Ya existe un plan con el identificador "${dto.id}"`,
        );
      }
    }

    return this.prisma.planSuscripcion.create({
      data: {
        ...(numId !== undefined ? { id: numId } : {}),
        nombre: dto.nombre,
        descripcion: dto.descripcion || null,
        precioDolares: new Prisma.Decimal(dto.precioDolares),
        duracionDiasVigencia: dto.duracionDiasVigencia,
        limitePreguntasGratis: dto.limitePreguntasGratis ?? 20,
        accesoSimuladoresIlimitados: dto.accesoSimuladoresIlimitados ?? false,
        accesoAnaliticaAvanzada: dto.accesoAnaliticaAvanzada ?? false,
        activo: dto.activo ?? true,
      },
    });
  }

  /**
   * Actualiza precios, días o beneficios de un plan
   */
  async actualizarPlan(id: string | number, dto: ActualizarPlanDto) {
    const numId = Number(id);
    const plan = await this.prisma.planSuscripcion.findFirst({
      where: {
        OR: [
          ...(isNaN(numId) ? [] : [{ id: numId }]),
          { nombre: { equals: String(id).trim(), mode: 'insensitive' } },
        ],
      },
    });
    if (!plan) throw new NotFoundException('Plan no encontrado');

    const dataPlan: any = { ...dto };
    if (dto.precioDolares !== undefined) {
      dataPlan.precioDolares = new Prisma.Decimal(dto.precioDolares);
    }

    return this.prisma.planSuscripcion.update({
      where: { id: plan.id },
      data: dataPlan,
    });
  }

  /**
   * Elimina o desactiva un plan comercial
   */
  async eliminarPlan(id: string | number) {
    const numId = Number(id);
    const plan = await this.prisma.planSuscripcion.findFirst({
      where: {
        OR: [
          ...(isNaN(numId) ? [] : [{ id: numId }]),
          { nombre: { equals: String(id).trim(), mode: 'insensitive' } },
        ],
      },
      include: { _count: { select: { suscripciones: true } } },
    });
    if (!plan) throw new NotFoundException('Plan no encontrado');

    if (plan._count.suscripciones > 0) {
      await this.prisma.planSuscripcion.update({
        where: { id: plan.id },
        data: { activo: false },
      });
      return {
        mensaje:
          'El plan posee suscripciones activas asociadas. Se ha desactivado para nuevas compras.',
        accion: 'DESACTIVADO',
        id: plan.id,
      };
    }

    await this.prisma.planSuscripcion.delete({ where: { id: plan.id } });
    return {
      mensaje: 'Plan eliminado definitivamente de la base de datos',
      accion: 'ELIMINADO',
      id: plan.id,
    };
  }

  // ============================================================================
  // 5. CRUD DE PROGRAMAS ACADÉMICOS Y ÁREAS TEMÁTICAS CACES
  // ============================================================================

  /**
   * Lista todos los programas académicos registrados (activos e inactivos)
   * con sus submódulos y conteos reales desde la base de datos.
   */
  async listarProgramasAcademicos() {
    const programas = await this.prisma.programaAcademico.findMany({
      include: {
        submodulos: {
          orderBy: { nombre: 'asc' },
          include: {
            _count: {
              select: { preguntas: true },
            },
          },
        },
        configuracionesSimulador: {
          orderBy: { totalPreguntas: 'desc' },
        },
        _count: {
          select: {
            submodulos: true,
          },
        },
      },
      orderBy: { creadoEn: 'asc' },
    });

    const userIds = [
      ...programas.map((p) => p.creadoPorId),
      ...programas.map((p) => p.modificadoPorId),
    ];
    const userMap = await this.obtenerMapaNombresUsuarios(userIds);

    return programas.map((prog) => {
      const totalPreguntas = prog.submodulos.reduce(
        (acum, s) => acum + (s._count?.preguntas ?? 0),
        0,
      );
      const creadoPorNombre = prog.creadoPorId ? userMap.get(prog.creadoPorId) || 'Usuario Administrador' : null;
      const modificadoPorNombre = prog.modificadoPorId ? userMap.get(prog.modificadoPorId) || 'Usuario Administrador' : null;
      const modificadoTexto = modificadoPorNombre
        ? `Modificado por ${modificadoPorNombre}`
        : 'Sin modificaciones';

      return {
        id: prog.id,
        nombre: prog.nombre,
        activo: prog.activo,
        codigoBackend: prog.nombre.toUpperCase(),
        codigoCorto: prog.nombre.slice(0, 4).toUpperCase(),
        descripcion: `Submódulos clínicos y banco de preguntas de ${prog.nombre}.`,
        creadoEn: prog.creadoEn,
        actualizadoEn: prog.actualizadoEn,
        creadoPorId: prog.creadoPorId,
        creadoPorNombre,
        modificadoPorId: prog.modificadoPorId,
        modificadoPorNombre,
        modificadoTexto,
        totalSubmodulos: prog._count?.submodulos ?? prog.submodulos.length,
        totalPreguntas,
        submodulos: prog.submodulos.map((s) => ({
          id: s.id,
          programaId: s.programaAcademicoId,
          nombre: s.nombre,
          descripcion: s.descripcion,
          activo: s.activo,
          totalPreguntas: s._count?.preguntas ?? 0,
        })),
      };
    });
  }

  /**
   * Registra una nueva carrera CACES con su temario y configuración oficial de simulacro
   */
  async crearProgramaAcademico(dto: CrearProgramaDto) {
    const nombreNormalizado = dto.nombre.trim();
    const idNum = typeof dto.id === 'number' ? dto.id : undefined;

    const existeId = await this.prisma.programaAcademico.findFirst({
      where: {
        OR: [
          ...(idNum !== undefined ? [{ id: idNum }] : []),
          { nombre: { equals: nombreNormalizado, mode: 'insensitive' } },
        ],
      },
    });
    if (existeId)
      throw new ConflictException(
        `Ya existe un programa académico con el nombre "${dto.nombre}"`,
      );

    return this.prisma.$transaction(async (tx) => {
      const programa = await tx.programaAcademico.create({
        data: {
          ...(idNum !== undefined ? { id: idNum } : {}),
          nombre: nombreNormalizado,
          activo: dto.activo ?? true,
        },
      });

      const temario = await tx.temarioVersion.create({
        data: {
          programaAcademicoId: programa.id,
          codigoVersion: 'V2026-OFICIAL',
          activo: true,
        },
      });

      await tx.configuracionSimulador.create({
        data: {
          programaAcademicoId: programa.id,
          titulo: `Simulacro Oficial CACES - ${dto.nombre.trim()}`,
          duracionMinutos: dto.duracionMinutos || 180,
          totalPreguntas: dto.totalPreguntas || 120,
          notaMinimaAprobacion: dto.notaMinimaAprobacion || 70,
          modalidad: 'SIMULACRO_OFICIAL',
          activo: true,
        },
      });

      // Crear un submódulo inicial general para que inmediatamente admita preguntas
      const subGeneral = await tx.submoduloAcademico.create({
        data: {
          programaAcademicoId: programa.id,
          nombre: `${dto.nombre.trim()} General`,
          descripcion: `Submódulo general y fundamentos de ${dto.nombre.trim()}`,
          activo: true,
        },
      });

      return {
        mensaje: 'Programa académico y simulador oficial creados exitosamente',
        programa,
        temarioId: temario.id,
        submoduloInicialId: subGeneral.id,
      };
    });
  }

  /**
   * Actualiza el programa académico y sus parámetros de examen
   */
  async actualizarProgramaAcademico(id: string | number, dto: ActualizarProgramaDto) {
    const numId = Number(id);
    const programa = await this.prisma.programaAcademico.findFirst({
      where: {
        OR: [
          ...(isNaN(numId) ? [] : [{ id: numId }]),
          { nombre: { equals: String(id).trim(), mode: 'insensitive' } },
        ],
      },
    });
    if (!programa)
      throw new NotFoundException('Programa académico no encontrado');

    const data: any = {};
    if (dto.nombre !== undefined) data.nombre = dto.nombre.trim();
    if (dto.activo !== undefined) data.activo = dto.activo;

    return this.prisma.$transaction(async (tx) => {
      let programaActualizado = programa;
      if (Object.keys(data).length > 0) {
        programaActualizado = await tx.programaAcademico.update({
          where: { id: programa.id },
          data,
        });

        // Cascada de estado: Si se suspende o reactiva un módulo por completo,
        // sus submódulos y configuraciones deben replicar el estado inmediatamente.
        if (dto.activo !== undefined) {
          await tx.submoduloAcademico.updateMany({
            where: { programaAcademicoId: programa.id },
            data: { activo: dto.activo },
          });
          await tx.configuracionSimulador.updateMany({
            where: { programaAcademicoId: programa.id },
            data: { activo: dto.activo },
          });
        }
      }

      if (
        dto.duracionMinutos ||
        dto.totalPreguntas ||
        dto.notaMinimaAprobacion
      ) {
        const config = await tx.configuracionSimulador.findFirst({
          where: { programaAcademicoId: programa.id, modalidad: 'SIMULACRO_OFICIAL' },
        });
        if (config) {
          await tx.configuracionSimulador.update({
            where: { id: config.id },
            data: {
              ...(dto.duracionMinutos
                ? { duracionMinutos: dto.duracionMinutos }
                : {}),
              ...(dto.totalPreguntas
                ? { totalPreguntas: dto.totalPreguntas }
                : {}),
              ...(dto.notaMinimaAprobacion
                ? { notaMinimaAprobacion: dto.notaMinimaAprobacion }
                : {}),
            },
          });
        }
      }

      return {
        mensaje: 'Programa académico actualizado exitosamente',
        id: programa.id,
        programa: programaActualizado,
      };
    });
  }

  /**
   * Desactiva un programa académico
   */
  async eliminarProgramaAcademico(id: string | number) {
    const numId = Number(id);
    const programa = await this.prisma.programaAcademico.findFirst({
      where: {
        OR: [
          ...(isNaN(numId) ? [] : [{ id: numId }]),
          { nombre: { equals: String(id).trim(), mode: 'insensitive' } },
        ],
      },
    });
    if (!programa) throw new NotFoundException('Programa académico no encontrado');

    await this.prisma.$transaction(async (tx) => {
      await tx.programaAcademico.update({
        where: { id: programa.id },
        data: { activo: false },
      });
      await tx.submoduloAcademico.updateMany({
        where: { programaAcademicoId: programa.id },
        data: { activo: false },
      });
    });

    return {
      mensaje: 'Programa académico y submódulos suspendidos correctamente',
      id: programa.id,
      activo: false,
    };
  }

  /**
   * Crea un área temática en el temario activo de una carrera
   */
  async crearAreaAcademica(dto: CrearAreaDto) {
    const progNum = Number(dto.programaId);
    const temario = await this.prisma.temarioVersion.findFirst({
      where: {
        OR: [
          ...(isNaN(progNum) ? [] : [{ programaAcademicoId: progNum, activo: true }]),
          { id: dto.programaId },
          { programa: { nombre: { equals: dto.programaId.trim(), mode: 'insensitive' } } },
        ],
      },
      orderBy: { creadoEn: 'desc' },
    });

    if (!temario) {
      throw new NotFoundException(
        'No se encontró un temario oficial activo para el programa especificado',
      );
    }

    const area = await this.prisma.areaAcademica.create({
      data: {
        temarioVersionId: temario.id,
        nombre: dto.nombre,
        descripcion: dto.descripcion || null,
        pesoPorcentual: dto.pesoPorcentual,
      },
    });

    return {
      mensaje: 'Área académica creada exitosamente',
      area,
    };
  }

  /**
   * Actualiza nombre, descripción o peso de un área temática
   */
  async actualizarAreaAcademica(id: string, dto: ActualizarAreaDto) {
    const area = await this.prisma.areaAcademica.findUnique({ where: { id } });
    if (!area) throw new NotFoundException('Área académica no encontrada');

    const areaActualizada = await this.prisma.areaAcademica.update({
      where: { id },
      data: dto,
    });

    return {
      mensaje: 'Área académica actualizada exitosamente',
      area: areaActualizada,
    };
  }

  /**
   * Elimina un área académica si no contiene preguntas asociadas
   */
  async eliminarAreaAcademica(id: string) {
    const area = await this.prisma.areaAcademica.findUnique({
      where: { id },
      include: {
        subareasCompetencias: {
          include: { preguntas: { take: 1 } },
        },
      },
    });

    if (!area) throw new NotFoundException('Área académica no encontrada');

    const tienePreguntas = area.subareasCompetencias.some(
      (s) => s.preguntas.length > 0,
    );
    if (tienePreguntas) {
      throw new ConflictException(
        'No se puede eliminar el área porque contiene preguntas asociadas en el banco',
      );
    }

    await this.prisma.areaAcademica.delete({ where: { id } });
    return {
      mensaje: 'Área académica eliminada exitosamente',
      id,
    };
  }

  // ============================================================================
  // 5.1 GESTIÓN DE SUBMÓDULOS ACADÉMICOS (NIVEL 2 DIRECTO)
  // ============================================================================

  /**
   * Lista submódulos académicos con conteo de preguntas y filtros por módulo/estado
   */
  async listarSubmodulos(programaId?: string, activo?: boolean) {
    const where: any = {};

    if (programaId && programaId.trim()) {
      const progClean = programaId.trim().toUpperCase().replace('PROG-', '').replace('CACES-', '');
      const progNum = Number(progClean);
      if (!isNaN(progNum) && progClean !== '') {
        where.OR = [
          { programaAcademicoId: progNum },
          { programa: { nombre: { contains: progClean, mode: 'insensitive' } } },
        ];
      } else {
        where.programa = {
          nombre: { contains: progClean, mode: 'insensitive' },
        };
      }
    }

    if (activo !== undefined) {
      where.activo = activo;
    }

    const submodulos = await this.prisma.submoduloAcademico.findMany({
      where,
      include: {
        programa: true,
        _count: {
          select: { preguntas: true },
        },
      },
      orderBy: { nombre: 'asc' },
    });

    const userIds = [
      ...submodulos.map((s) => s.creadoPorId),
      ...submodulos.map((s) => s.modificadoPorId),
    ];
    const userMap = await this.obtenerMapaNombresUsuarios(userIds);

    return submodulos.map((s) => {
      const creadoPorNombre = s.creadoPorId ? userMap.get(s.creadoPorId) || 'Usuario Administrador' : null;
      const modificadoPorNombre = s.modificadoPorId ? userMap.get(s.modificadoPorId) || 'Usuario Administrador' : null;
      const modificadoTexto = modificadoPorNombre ? `Modificado por ${modificadoPorNombre}` : 'Sin modificaciones';

      return {
        id: s.id,
        programaId: s.programaAcademicoId,
        programaNombre: s.programa.nombre,
        programaActivo: s.programa.activo,
        nombre: s.nombre,
        descripcion: s.descripcion,
        activo: s.activo,
        totalPreguntas: s._count.preguntas,
        creadoEn: s.creadoEn,
        actualizadoEn: s.actualizadoEn,
        creadoPorId: s.creadoPorId,
        creadoPorNombre,
        modificadoPorId: s.modificadoPorId,
        modificadoPorNombre,
        modificadoTexto,
      };
    });
  }

  /**
   * Obtiene el detalle de un submódulo académico por ID
   */
  async obtenerSubmoduloPorId(id: string) {
    const submodulo = await this.prisma.submoduloAcademico.findUnique({
      where: { id },
      include: {
        programa: true,
        _count: {
          select: { preguntas: true },
        },
      },
    });

    if (!submodulo) {
      throw new NotFoundException(`Submódulo académico con ID "${id}" no encontrado`);
    }

    const userMap = await this.obtenerMapaNombresUsuarios([
      submodulo.creadoPorId,
      submodulo.modificadoPorId,
    ]);
    const creadoPorNombre = submodulo.creadoPorId ? userMap.get(submodulo.creadoPorId) || 'Usuario Administrador' : null;
    const modificadoPorNombre = submodulo.modificadoPorId ? userMap.get(submodulo.modificadoPorId) || 'Usuario Administrador' : null;
    const modificadoTexto = modificadoPorNombre ? `Modificado por ${modificadoPorNombre}` : 'Sin modificaciones';

    return {
      id: submodulo.id,
      programaId: submodulo.programaAcademicoId,
      programaNombre: submodulo.programa.nombre,
      programaActivo: submodulo.programa.activo,
      nombre: submodulo.nombre,
      descripcion: submodulo.descripcion,
      activo: submodulo.activo,
      totalPreguntas: submodulo._count.preguntas,
      creadoEn: submodulo.creadoEn,
      actualizadoEn: submodulo.actualizadoEn,
      creadoPorId: submodulo.creadoPorId,
      creadoPorNombre,
      modificadoPorId: submodulo.modificadoPorId,
      modificadoPorNombre,
      modificadoTexto,
    };
  }

  /**
   * Crea un nuevo submódulo académico validando unicidad por módulo
   */
  async crearSubmodulo(dto: CrearSubmoduloDto) {
    const progIdNum = Number(dto.programaAcademicoId);
    const progIdStr = String(dto.programaAcademicoId).trim();
    const programa = await this.prisma.programaAcademico.findFirst({
      where: {
        OR: [
          ...(isNaN(progIdNum) ? [] : [{ id: progIdNum }]),
          { nombre: { equals: progIdStr, mode: 'insensitive' } },
        ],
      },
    });

    if (!programa) {
      throw new NotFoundException(
        `El módulo académico "${dto.programaAcademicoId}" no existe en el sistema`,
      );
    }

    const nombreNormalizado = dto.nombre.trim().replace(/\s+/g, ' ');

    // Validar nombre duplicado dentro del mismo programa (case-insensitive)
    const existente = await this.prisma.submoduloAcademico.findFirst({
      where: {
        programaAcademicoId: programa.id,
        nombre: {
          equals: nombreNormalizado,
          mode: 'insensitive',
        },
      },
    });

    if (existente) {
      throw new ConflictException(
        `Ya existe un submódulo con el nombre "${nombreNormalizado}" en el módulo ${programa.nombre}`,
      );
    }

    const submodulo = await this.prisma.submoduloAcademico.create({
      data: {
        programaAcademicoId: programa.id,
        nombre: nombreNormalizado,
        descripcion: dto.descripcion || null,
        activo: dto.activo !== undefined ? dto.activo : true,
      },
      include: { programa: true },
    });

    const userMap = await this.obtenerMapaNombresUsuarios([submodulo.creadoPorId]);
    const creadoPorNombre = submodulo.creadoPorId ? userMap.get(submodulo.creadoPorId) || 'Usuario Administrador' : null;

    const submoduloPayload = {
      id: submodulo.id,
      programaId: submodulo.programaAcademicoId,
      programaNombre: submodulo.programa.nombre,
      nombre: submodulo.nombre,
      descripcion: submodulo.descripcion,
      activo: submodulo.activo,
      totalPreguntas: 0,
      creadoEn: submodulo.creadoEn,
      actualizadoEn: submodulo.actualizadoEn,
      creadoPorId: submodulo.creadoPorId,
      creadoPorNombre,
      modificadoPorId: null,
      modificadoPorNombre: null,
      modificadoTexto: 'Sin modificaciones',
    };

    return {
      mensaje: 'Submódulo académico creado exitosamente',
      datos: submoduloPayload,
      submodulo: submoduloPayload,
      ...submoduloPayload,
    };
  }

  /**
   * Actualiza los datos de un submódulo académico
   */
  async actualizarSubmodulo(id: string, dto: ActualizarSubmoduloDto) {
    const submodulo = await this.prisma.submoduloAcademico.findUnique({
      where: { id },
    });

    if (!submodulo) {
      throw new NotFoundException(`Submódulo académico con ID "${id}" no encontrado`);
    }

    const dataToUpdate: any = {};

    if (dto.nombre !== undefined) {
      const nombreNormalizado = dto.nombre.trim().replace(/\s+/g, ' ');
      // Validar que no colisione con otro submódulo del mismo programa
      const duplicado = await this.prisma.submoduloAcademico.findFirst({
        where: {
          programaAcademicoId: submodulo.programaAcademicoId,
          nombre: {
            equals: nombreNormalizado,
            mode: 'insensitive',
          },
          id: { not: id },
        },
      });

      if (duplicado) {
        throw new ConflictException(
          `Ya existe otro submódulo con el nombre "${nombreNormalizado}" en este módulo`,
        );
      }

      dataToUpdate.nombre = nombreNormalizado;
    }

    if (dto.descripcion !== undefined) {
      dataToUpdate.descripcion = dto.descripcion ? dto.descripcion.trim() : null;
    }

    if (dto.activo !== undefined) {
      dataToUpdate.activo = dto.activo;
    }

    const actualizado = await this.prisma.submoduloAcademico.update({
      where: { id },
      data: dataToUpdate,
      include: {
        programa: true,
        _count: { select: { preguntas: true } },
      },
    });

    const userMap = await this.obtenerMapaNombresUsuarios([
      actualizado.creadoPorId,
      actualizado.modificadoPorId,
    ]);
    const creadoPorNombre = actualizado.creadoPorId ? userMap.get(actualizado.creadoPorId) || 'Usuario Administrador' : null;
    const modificadoPorNombre = actualizado.modificadoPorId ? userMap.get(actualizado.modificadoPorId) || 'Usuario Administrador' : null;
    const modificadoTexto = modificadoPorNombre
      ? `Modificado por ${modificadoPorNombre}`
      : 'Sin modificaciones';

    const submoduloPayload = {
      id: actualizado.id,
      programaId: actualizado.programaAcademicoId,
      programaNombre: actualizado.programa.nombre,
      nombre: actualizado.nombre,
      descripcion: actualizado.descripcion,
      activo: actualizado.activo,
      totalPreguntas: actualizado._count.preguntas,
      creadoEn: actualizado.creadoEn,
      actualizadoEn: actualizado.actualizadoEn,
      creadoPorId: actualizado.creadoPorId,
      creadoPorNombre,
      modificadoPorId: actualizado.modificadoPorId,
      modificadoPorNombre,
      modificadoTexto,
    };

    return {
      mensaje: 'Submódulo académico actualizado exitosamente',
      datos: submoduloPayload,
      submodulo: submoduloPayload,
      ...submoduloPayload,
    };
  }

  /**
   * Alterna el estado activo/inactivo (desactivación lógica)
   */
  async alternarEstadoSubmodulo(id: string) {
    const submodulo = await this.prisma.submoduloAcademico.findUnique({
      where: { id },
    });

    if (!submodulo) {
      throw new NotFoundException(`Submódulo académico con ID "${id}" no encontrado`);
    }

    const nuevoEstado = !submodulo.activo;
    const actualizado = await this.prisma.submoduloAcademico.update({
      where: { id },
      data: { activo: nuevoEstado },
    });

    const userMap = await this.obtenerMapaNombresUsuarios([actualizado.modificadoPorId]);
    const modificadoPorNombre = actualizado.modificadoPorId ? userMap.get(actualizado.modificadoPorId) || 'Usuario Administrador' : null;
    const modificadoTexto = modificadoPorNombre ? `Modificado por ${modificadoPorNombre}` : 'Sin modificaciones';

    const submoduloPayload = {
      id: actualizado.id,
      nombre: actualizado.nombre,
      activo: actualizado.activo,
      modificadoPorId: actualizado.modificadoPorId,
      modificadoPorNombre,
      modificadoTexto,
    };

    return {
      mensaje: `Submódulo académico ${nuevoEstado ? 'activado' : 'desactivado'} exitosamente`,
      datos: submoduloPayload,
      submodulo: submoduloPayload,
      ...submoduloPayload,
    };
  }

  /**
   * Elimina un submódulo académico únicamente si no tiene preguntas asociadas
   */
  async eliminarSubmodulo(id: string) {
    const submodulo = await this.prisma.submoduloAcademico.findUnique({
      where: { id },
      include: {
        _count: {
          select: { preguntas: true },
        },
      },
    });

    if (!submodulo) {
      throw new NotFoundException(`Submódulo académico con ID "${id}" no encontrado`);
    }

    if (submodulo._count.preguntas > 0) {
      throw new ConflictException(
        `No se puede eliminar el submódulo "${submodulo.nombre}" porque contiene ${submodulo._count.preguntas} pregunta(s) asociada(s). Utilice la desactivación lógica en su lugar.`,
      );
    }

    await this.prisma.submoduloAcademico.delete({
      where: { id },
    });

    return {
      mensaje: 'Submódulo académico eliminado exitosamente',
      id,
    };
  }

  // ============================================================================
  // 6. GESTIÓN DE TRABAJADORES (PERFILES EXCLUSIVOS DE STAFF / SUPERADMIN / TESORERÍA)
  // ============================================================================

  /**
   * Lista exclusiva de trabajadores y personal administrativo
   */
  async listarTrabajadores(termino?: string, departamento?: string) {
    const whereClause: any = {};

    if (departamento) {
      whereClause.departamentoRel = {
        nombre: {
          contains: departamento,
          mode: 'insensitive',
        },
      };
    }

    if (termino && termino.trim()) {
      const busqueda = termino.trim();
      whereClause.OR = [
        { cargo: { contains: busqueda, mode: 'insensitive' } },
        { departamentoRel: { nombre: { contains: busqueda, mode: 'insensitive' } } },
        {
          usuario: {
            OR: [
              { nombreCompleto: { contains: busqueda, mode: 'insensitive' } },
              { correo: { contains: busqueda, mode: 'insensitive' } },
              { cedula: { contains: busqueda, mode: 'insensitive' } },
            ],
          },
        },
      ];
    }

    const perfiles = await this.prisma.perfilTrabajador.findMany({
      where: whereClause,
      include: {
        departamentoRel: true,
        departamentosLinks: {
          include: {
            departamento: true,
          },
        },
        usuario: {
          include: {
            roles: {
              include: {
                rol: true,
              },
            },
          },
        },
      },
      orderBy: [{ activo: 'desc' }, { creadoEn: 'desc' }],
    });

    return perfiles.map((p) => {
      const u = p.usuario;
      const rolesNombres = u.roles.map((r: any) => r.rol.nombre);
      const nombresDivididos = u.nombreCompleto?.split(' ') || [];
      const primerNombre = u.nombre || nombresDivididos[0] || '';
      const apellidos = u.apellido || nombresDivididos.slice(1).join(' ') || '';

      const mapaDeptos = new Map<string, { id: string; nombre: string }>();
      if (p.departamentoRel) {
        mapaDeptos.set(p.departamentoRel.id, {
          id: p.departamentoRel.id,
          nombre: p.departamentoRel.nombre,
        });
      }
      for (const link of p.departamentosLinks || []) {
        if (link.departamento) {
          mapaDeptos.set(link.departamento.id, {
            id: link.departamento.id,
            nombre: link.departamento.nombre,
          });
        }
      }
      const departamentos = Array.from(mapaDeptos.values());

      return {
        id: p.usuarioId,
        usuarioId: u.id,
        cedula: u.cedula || null,
        nombre: primerNombre,
        apellido: apellidos,
        nombreCompleto: u.nombreCompleto,
        correo: u.correo,
        telefonoContacto: u.telefonoContacto || null,
        cargo: p.cargo,
        departamento:
          departamentos.length > 0
            ? departamentos.map((d) => d.nombre).join(', ')
            : p.departamentoRel?.nombre || 'Sin asignar',
        departamentoId: p.departamentoId || departamentos[0]?.id || null,
        departamentoIds: departamentos.map((d) => d.id),
        departamentos,
        telefonoOficina: p.telefonoOficina || null,
        fechaIngreso: p.fechaIngreso.toISOString().split('T')[0],
        activo: p.activo && u.activo,
        roles: rolesNombres,
        rolPrincipal: rolesNombres[0] || 'STAFF',
        observaciones: p.observaciones || null,
        creadoEn: p.creadoEn.toISOString(),
      };
    });
  }

  /**
   * Obtiene el detalle de un trabajador por su ID de perfil o ID de usuario
   */
  async obtenerTrabajadorPorId(id: string) {
    const perfil = await this.prisma.perfilTrabajador.findUnique({
      where: { usuarioId: id },
      include: {
        departamentoRel: true,
        usuario: {
          include: {
            roles: {
              include: {
                rol: true,
              },
            },
          },
        },
      },
    });

    if (!perfil) {
      throw new NotFoundException('Perfil de trabajador no encontrado');
    }

    const u = perfil.usuario;
    const rolesNombres = u.roles.map((r: any) => r.rol.nombre);

    return {
      id: perfil.usuarioId,
      usuarioId: u.id,
      cedula: u.cedula || null,
      nombre: u.nombre,
      apellido: u.apellido,
      nombreCompleto: u.nombreCompleto,
      correo: u.correo,
      telefonoContacto: u.telefonoContacto,
      cargo: perfil.cargo,
      departamento: perfil.departamentoRel?.nombre || 'Sin asignar',
      departamentoId: perfil.departamentoId,
      telefonoOficina: perfil.telefonoOficina,
      fechaIngreso: perfil.fechaIngreso.toISOString().split('T')[0],
      activo: perfil.activo && u.activo,
      roles: rolesNombres,
      rolPrincipal: rolesNombres[0] || 'STAFF',
      observaciones: perfil.observaciones,
      creadoEn: perfil.creadoEn.toISOString(),
      actualizadoEn: perfil.actualizadoEn.toISOString(),
    };
  }

  /**
   * Registra un nuevo trabajador en el sistema
   */
  async crearTrabajador(dto: CrearTrabajadorDto) {
    const correoNormalizado = dto.correo.toLowerCase().trim();

    const usuarioExistente = await this.prisma.usuario.findFirst({
      where: {
        OR: [
          { correo: { equals: correoNormalizado, mode: 'insensitive' } },
          ...(dto.cedula ? [{ cedula: dto.cedula.trim() }] : []),
        ],
      },
    });

    if (usuarioExistente) {
      const coincideCorreo =
        usuarioExistente.correo.toLowerCase().trim() === correoNormalizado;
      if (coincideCorreo) {
        throw new ConflictException(
          'El correo electrónico ya se encuentra registrado en el sistema. No se puede crear un trabajador con un correo existente.',
        );
      }
      throw new ConflictException(
        'El número de cédula de identidad ya se encuentra registrado en el sistema.',
      );
    }

    const valClave = validarClaveSegura(dto.contrasena);
    if (!valClave.esValida) {
      throw new BadRequestException(
        valClave.motivo ||
          'La contraseña no cumple con los requisitos de seguridad requeridos',
      );
    }

    if (dto.rol === RolNombre.ESTUDIANTE) {
      throw new BadRequestException(
        'No se puede crear un trabajador con rol ESTUDIANTE',
      );
    }

    const rolDb = await this.prisma.rol.findUnique({
      where: { nombre: dto.rol },
    });

    if (!rolDb) {
      throw new BadRequestException(
        `El rol administrativo ${dto.rol} no está configurado en el sistema`,
      );
    }

    const salt = await bcrypt.genSalt(10);
    const contrasenaHash = await bcrypt.hash(dto.contrasena, salt);

    const primerNombre = dto.nombre.trim();
    const apellido = dto.apellido.trim();
    const nombreCompleto = `${primerNombre} ${apellido}`.trim();

    const resultado = await this.prisma.$transaction(async (tx) => {
      const nuevoUsuario = await tx.usuario.create({
        data: {
          correo: correoNormalizado,
          cedula: dto.cedula?.trim() || null,
          nombre: primerNombre,
          apellido,
          nombreCompleto,
          contrasenaHash,
          telefonoContacto: dto.telefonoContacto?.trim() || null,
          correoVerificado: true,
          activo: true,
          proveedorAuth: 'local',
        },
      });

      await tx.usuarioRol.create({
        data: {
          usuarioId: nuevoUsuario.id,
          rolId: rolDb.id,
        },
      });

      const idsUnicosCrear = Array.from(
        new Set(
          [
            ...(Array.isArray(dto.departamentoIds) ? dto.departamentoIds : []),
            ...(dto.departamentoId ? [dto.departamentoId] : []),
          ].filter(Boolean),
        ),
      );

      let resolvedDepartamentoId: string | null = idsUnicosCrear[0] || null;
      let resolvedDepartamentoNombre: string | null = dto.departamento?.trim() || null;

      if (resolvedDepartamentoId) {
        const depto = await tx.departamento.findUnique({
          where: { id: resolvedDepartamentoId },
        });
        if (depto) {
          resolvedDepartamentoNombre = depto.nombre;
        }
      } else if (resolvedDepartamentoNombre) {
        const depto = await tx.departamento.findFirst({
          where: {
            nombre: { equals: resolvedDepartamentoNombre, mode: 'insensitive' },
          },
        });
        if (depto) {
          resolvedDepartamentoId = depto.id;
          resolvedDepartamentoNombre = depto.nombre;
          idsUnicosCrear.push(depto.id);
        }
      }

      const nuevoPerfil = await tx.perfilTrabajador.create({
        data: {
          usuarioId: nuevoUsuario.id,
          cargo: dto.cargo?.trim() || null,
          departamentoId: resolvedDepartamentoId,
          telefonoOficina: dto.telefonoOficina?.trim() || null,
          observaciones: dto.observaciones?.trim() || null,
          activo: true,
        },
        include: {
          departamentoRel: true,
        },
      });

      if (idsUnicosCrear.length > 0) {
        await tx.perfilTrabajadorDepartamento.createMany({
          data: Array.from(new Set(idsUnicosCrear)).map((departamentoId) => ({
            usuarioId: nuevoUsuario.id,
            departamentoId,
          })),
          skipDuplicates: true,
        });
      }

      return { nuevoUsuario, nuevoPerfil, resolvedDepartamentoNombre };
    });

    this.logger.log(
      `Trabajador registrado exitosamente: ${resultado.nuevoUsuario.correo} (${dto.cargo})`,
    );

    return {
      mensaje: 'Trabajador registrado exitosamente en el sistema',
      trabajador: {
        id: resultado.nuevoPerfil.usuarioId,
        usuarioId: resultado.nuevoUsuario.id,
        correo: resultado.nuevoUsuario.correo,
        nombreCompleto: resultado.nuevoUsuario.nombreCompleto,
        cargo: resultado.nuevoPerfil.cargo,
        departamento:
          resultado.nuevoPerfil.departamentoRel?.nombre ||
          resultado.resolvedDepartamentoNombre ||
          'Sin asignar',
        rol: dto.rol,
        activo: true,
      },
    };
  }

  /**
   * Actualiza el perfil de un trabajador y sus datos de usuario
   */
  async actualizarTrabajador(id: string, dto: ActualizarTrabajadorDto) {
    const perfil = await this.prisma.perfilTrabajador.findUnique({
      where: { usuarioId: id },
      include: {
        departamentoRel: true,
        usuario: {
          include: {
            roles: {
              include: { rol: true },
            },
          },
        },
      },
    });

    if (!perfil) {
      throw new NotFoundException('Perfil de trabajador no encontrado');
    }

    const usuarioId = perfil.usuarioId;

    if (
      dto.correo &&
      dto.correo.toLowerCase().trim() !==
        perfil.usuario.correo.toLowerCase().trim()
    ) {
      throw new BadRequestException(
        'El correo electrónico es un identificador único de la cuenta y no puede modificarse.',
      );
    }

    if (dto.cedula && dto.cedula.trim() !== perfil.usuario.cedula) {
      const cedulaExistente = await this.prisma.usuario.findFirst({
        where: {
          cedula: dto.cedula.trim(),
          id: { not: usuarioId },
        },
      });
      if (cedulaExistente) {
        throw new ConflictException(
          'La cédula ingresada ya pertenece a otro usuario',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      const dataUsuario: any = {};
      if (dto.nombre !== undefined)
        dataUsuario.nombre = dto.nombre?.trim() || null;
      if (dto.apellido !== undefined)
        dataUsuario.apellido = dto.apellido?.trim() || null;
      if (dto.nombre || dto.apellido) {
        const nom = dto.nombre?.trim() || perfil.usuario.nombre || '';
        const ape = dto.apellido?.trim() || perfil.usuario.apellido || '';
        dataUsuario.nombreCompleto = `${nom} ${ape}`.trim();
      }
      if (dto.cedula !== undefined)
        dataUsuario.cedula = dto.cedula?.trim() || null;
      if (dto.telefonoContacto !== undefined) {
        dataUsuario.telefonoContacto = dto.telefonoContacto?.trim() || null;
      }
      if (dto.activo !== undefined) dataUsuario.activo = dto.activo;

      if (dto.rol && dto.rol !== RolNombre.ESTUDIANTE) {
        const nuevoRolDb = await tx.rol.findUnique({
          where: { nombre: dto.rol },
        });

        if (nuevoRolDb) {
          await tx.usuarioRol.deleteMany({
            where: { usuarioId },
          });
          await tx.usuarioRol.create({
            data: {
              usuarioId,
              rolId: nuevoRolDb.id,
            },
          });
        }
      }

      if (Object.keys(dataUsuario).length > 0) {
        await tx.usuario.update({
          where: { id: usuarioId },
          data: dataUsuario,
        });
      }

      const dataPerfil: any = {};
      if (dto.cargo !== undefined) dataPerfil.cargo = dto.cargo?.trim() || null;

      if (
        dto.departamentoIds !== undefined ||
        dto.departamentoId !== undefined ||
        dto.departamento !== undefined
      ) {
        const idsUnicosEdit = Array.from(
          new Set(
            [
              ...(Array.isArray(dto.departamentoIds) ? dto.departamentoIds : []),
              ...(dto.departamentoId ? [dto.departamentoId] : []),
            ].filter(Boolean),
          ),
        );

        let deptoId: string | null = idsUnicosEdit[0] || null;
        let deptoNombre = dto.departamento?.trim() || null;

        if (deptoId) {
          const d = await tx.departamento.findUnique({ where: { id: deptoId } });
          if (d) deptoNombre = d.nombre;
        } else if (deptoNombre) {
          const d = await tx.departamento.findFirst({
            where: { nombre: { equals: deptoNombre, mode: 'insensitive' } },
          });
          if (d) {
            deptoId = d.id;
            deptoNombre = d.nombre;
            idsUnicosEdit.push(d.id);
          }
        }
        dataPerfil.departamentoId = deptoId;

        if (dto.departamentoIds !== undefined || deptoId) {
          await tx.perfilTrabajadorDepartamento.deleteMany({
            where: { usuarioId },
          });
          const idsFinales = Array.from(new Set(idsUnicosEdit));
          if (idsFinales.length > 0) {
            await tx.perfilTrabajadorDepartamento.createMany({
              data: idsFinales.map((departamentoId) => ({
                usuarioId,
                departamentoId,
              })),
              skipDuplicates: true,
            });
          }
        }
      }

      if (dto.telefonoOficina !== undefined) {
        dataPerfil.telefonoOficina = dto.telefonoOficina?.trim() || null;
      }
      if (dto.observaciones !== undefined) {
        dataPerfil.observaciones = dto.observaciones?.trim() || null;
      }
      if (dto.activo !== undefined) dataPerfil.activo = dto.activo;

      if (Object.keys(dataPerfil).length > 0) {
        await tx.perfilTrabajador.update({
          where: { usuarioId },
          data: dataPerfil,
        });
      }
    });

    return this.obtenerTrabajadorPorId(usuarioId);
  }

  /**
   * Alterna el estado activo/inactivo de un trabajador
   */
  async alternarEstadoTrabajador(id: string) {
    const perfil = await this.prisma.perfilTrabajador.findUnique({
      where: { usuarioId: id },
    });

    if (!perfil) {
      throw new NotFoundException('Perfil de trabajador no encontrado');
    }

    const nuevoEstado = !perfil.activo;

    await this.prisma.$transaction(async (tx) => {
      await tx.perfilTrabajador.update({
        where: { usuarioId: perfil.usuarioId },
        data: { activo: nuevoEstado },
      });
      await tx.usuario.update({
        where: { id: perfil.usuarioId },
        data: { activo: nuevoEstado },
      });
    });

    return {
      mensaje: `Trabajador ${nuevoEstado ? 'activado' : 'desactivado'} exitosamente`,
      id: perfil.usuarioId,
      activo: nuevoEstado,
    };
  }

  // ============================================================================
  // 9. GESTIÓN DE DEPARTAMENTOS INSTITUCIONALES (CRUD SUPERADMIN)
  // ============================================================================

  /**
   * Listar todos los departamentos con métricas de trabajadores
   */
  async listarDepartamentos(soloActivos = false) {
    const departamentos = await this.prisma.departamento.findMany({
      where: soloActivos ? { activo: true } : undefined,
      include: {
        trabajadores: {
          include: {
            usuario: {
              select: {
                id: true,
                nombreCompleto: true,
                correo: true,
                activo: true,
                roles: {
                  include: { rol: true },
                },
              },
            },
          },
        },
        trabajadoresLinks: {
          include: {
            trabajador: {
              include: {
                usuario: {
                  select: {
                    id: true,
                    nombreCompleto: true,
                    correo: true,
                    activo: true,
                    roles: {
                      include: { rol: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { nombre: 'asc' },
    });

    return departamentos.map((depto) => {
      const mapaPersonas = new Map<
        string,
        {
          id: string;
          nombreCompleto: string;
          correo: string;
          rol: string;
          activo: boolean;
        }
      >();

      const agregarPerfil = (perfil: any) => {
        if (!perfil?.usuario) return;
        const u = perfil.usuario;
        const rol = u.roles?.[0]?.rol?.nombre || 'ADMIN';
        mapaPersonas.set(u.id, {
          id: u.id,
          nombreCompleto: u.nombreCompleto,
          correo: u.correo,
          rol,
          activo: perfil.activo && u.activo,
        });
      };

      for (const p of depto.trabajadores || []) agregarPerfil(p);
      for (const link of depto.trabajadoresLinks || [])
        agregarPerfil(link.trabajador);

      const personas = Array.from(mapaPersonas.values()).sort((a, b) =>
        a.nombreCompleto.localeCompare(b.nombreCompleto),
      );
      const tieneSuperAdmin = personas.some(
        (p) => p.rol === RolNombre.SUPERADMIN,
      );

      return {
        id: depto.id,
        nombre: depto.nombre,
        descripcion: depto.descripcion,
        activo: depto.activo,
        creadoEn: depto.creadoEn,
        actualizadoEn: depto.actualizadoEn,
        tieneSuperAdmin,
        trabajadores: personas,
        _count: { trabajadores: personas.length },
      };
    });
  }

  /**
   * Obtener detalle de un departamento institucional por ID
   */
  async obtenerDepartamentoPorId(id: string) {
    const depto = await this.prisma.departamento.findUnique({
      where: { id },
      include: {
        trabajadores: {
          include: {
            usuario: {
              select: {
                id: true,
                nombreCompleto: true,
                correo: true,
                telefonoContacto: true,
                activo: true,
              },
            },
          },
        },
        _count: {
          select: { trabajadores: true },
        },
      },
    });

    if (!depto) {
      throw new NotFoundException(`Departamento con ID "${id}" no encontrado`);
    }

    return depto;
  }

  /**
   * Crear un nuevo departamento institucional
   */
  async crearDepartamento(dto: CrearDepartamentoDto) {
    const nombreNormalizado = dto.nombre.trim();

    const deptoExistente = await this.prisma.departamento.findFirst({
      where: {
        nombre: { equals: nombreNormalizado, mode: 'insensitive' },
      },
    });

    if (deptoExistente) {
      throw new ConflictException(
        `Ya existe un departamento con el nombre "${nombreNormalizado}"`,
      );
    }

    const nuevoDepto = await this.prisma.departamento.create({
      data: {
        nombre: nombreNormalizado,
        descripcion: dto.descripcion?.trim() || null,
        activo: dto.activo ?? true,
      },
      include: {
        _count: {
          select: { trabajadores: true },
        },
      },
    });

    this.logger.log(`Departamento institucional creado: ${nuevoDepto.nombre} (${nuevoDepto.id})`);
    return nuevoDepto;
  }

  /**
   * Actualizar un departamento institucional
   */
  async actualizarDepartamento(id: string, dto: ActualizarDepartamentoDto) {
    const depto = await this.prisma.departamento.findUnique({
      where: { id },
      include: {
        trabajadores: {
          include: {
            usuario: { include: { roles: { include: { rol: true } } } },
          },
        },
        trabajadoresLinks: {
          include: {
            trabajador: {
              include: {
                usuario: { include: { roles: { include: { rol: true } } } },
              },
            },
          },
        },
      },
    });

    if (!depto) {
      throw new NotFoundException(`Departamento con ID "${id}" no encontrado`);
    }

    if (dto.activo === false) {
      const tieneSuperAdmin =
        (depto.trabajadores || []).some((p) =>
          p.usuario.roles.some((r) => r.rol.nombre === RolNombre.SUPERADMIN),
        ) ||
        (depto.trabajadoresLinks || []).some((link) =>
          link.trabajador.usuario.roles.some(
            (r) => r.rol.nombre === RolNombre.SUPERADMIN,
          ),
        );

      if (tieneSuperAdmin) {
        throw new BadRequestException(
          'No se puede suspender este departamento porque tiene al menos un Superadministrador asignado.',
        );
      }
    }

    if (dto.nombre && dto.nombre.trim().toLowerCase() !== depto.nombre.toLowerCase()) {
      const nombreNormalizado = dto.nombre.trim();
      const duplicado = await this.prisma.departamento.findFirst({
        where: {
          nombre: { equals: nombreNormalizado, mode: 'insensitive' },
          id: { not: id },
        },
      });

      if (duplicado) {
        throw new ConflictException(
          `Ya existe otro departamento con el nombre "${nombreNormalizado}"`,
        );
      }
    }

    const deptoActualizado = await this.prisma.departamento.update({
      where: { id },
      data: {
        ...(dto.nombre !== undefined ? { nombre: dto.nombre.trim() } : {}),
        ...(dto.descripcion !== undefined ? { descripcion: dto.descripcion?.trim() || null } : {}),
        ...(dto.activo !== undefined ? { activo: dto.activo } : {}),
      },
      include: {
        _count: {
          select: { trabajadores: true },
        },
      },
    });

    this.logger.log(`Departamento institucional actualizado: ${deptoActualizado.nombre} (${id})`);
    return deptoActualizado;
  }

  /**
   * Eliminar o desactivar un departamento institucional
   */
  async eliminarDepartamento(id: string) {
    const depto = await this.prisma.departamento.findUnique({
      where: { id },
      include: {
        trabajadores: {
          include: {
            usuario: { include: { roles: { include: { rol: true } } } },
          },
        },
        trabajadoresLinks: {
          include: {
            trabajador: {
              include: {
                usuario: { include: { roles: { include: { rol: true } } } },
              },
            },
          },
        },
        _count: { select: { trabajadores: true } },
      },
    });

    if (!depto) {
      throw new NotFoundException(`Departamento con ID "${id}" no encontrado`);
    }

    const tieneSuperAdmin =
      (depto.trabajadores || []).some((p) =>
        p.usuario.roles.some((r) => r.rol.nombre === RolNombre.SUPERADMIN),
      ) ||
      (depto.trabajadoresLinks || []).some((link) =>
        link.trabajador.usuario.roles.some(
          (r) => r.rol.nombre === RolNombre.SUPERADMIN,
        ),
      );

    if (tieneSuperAdmin) {
      throw new BadRequestException(
        'No se puede eliminar ni suspender este departamento porque tiene al menos un Superadministrador asignado.',
      );
    }

    const idsAsignados = new Set<string>([
      ...(depto.trabajadores || []).map((t) => t.usuarioId),
      ...(depto.trabajadoresLinks || []).map((l) => l.usuarioId),
    ]);

    if (idsAsignados.size > 0) {
      const desactivado = await this.prisma.departamento.update({
        where: { id },
        data: { activo: false },
        include: {
          _count: { select: { trabajadores: true } },
        },
      });
      return {
        mensaje: `El departamento cuenta con ${idsAsignados.size} trabajador(es) asociado(s). Se ha desactivado para proteger el historial laboral.`,
        desactivado: true,
        departamento: desactivado,
      };
    }

    await this.prisma.departamento.delete({
      where: { id },
    });

    return {
      mensaje: `Departamento "${depto.nombre}" eliminado exitosamente`,
      id,
    };
  }

  // ============================================================================
  // 7. ENTIDADES FINANCIERAS (BANCOS Y COOPERATIVAS DE PAGO)
  // ============================================================================

  /**
   * Listar todos los bancos y cooperativas registrados
   */
  async listarBancosCooperativas(activo?: boolean) {
    const where: any = {};
    if (activo !== undefined) {
      where.activo = activo;
    }
    return this.prisma.bancoCooperativa.findMany({
      where,
      orderBy: { nombre: 'asc' },
      include: {
        _count: {
          select: { transacciones: true },
        },
      },
    });
  }

  /**
   * Crear un nuevo banco o cooperativa oficial
   */
  async crearBancoCooperativa(dto: CrearBancoCooperativaDto) {
    const existe = await this.prisma.bancoCooperativa.findFirst({
      where: {
        nombre: { equals: dto.nombre.trim(), mode: 'insensitive' },
      },
    });

    if (existe) {
      throw new ConflictException(
        `La entidad financiera "${dto.nombre.trim()}" ya se encuentra registrada.`,
      );
    }

    const creada = await this.prisma.bancoCooperativa.create({
      data: {
        nombre: dto.nombre.trim(),
        tipo: dto.tipo ?? 'BANCO',
        activo: dto.activo ?? true,
      },
    });

    return {
      mensaje: `Entidad financiera "${creada.nombre}" registrada exitosamente.`,
      entidad: creada,
    };
  }

  /**
   * Actualizar nombre, tipo o disponibilidad de un banco o cooperativa
   */
  async actualizarBancoCooperativa(
    id: string,
    dto: ActualizarBancoCooperativaDto,
  ) {
    const entidad = await this.prisma.bancoCooperativa.findUnique({
      where: { id },
    });

    if (!entidad) {
      throw new NotFoundException('Entidad financiera no encontrada');
    }

    if (dto.nombre && dto.nombre.trim().toLowerCase() !== entidad.nombre.toLowerCase()) {
      const duplicado = await this.prisma.bancoCooperativa.findFirst({
        where: {
          nombre: { equals: dto.nombre.trim(), mode: 'insensitive' },
          id: { not: id },
        },
      });

      if (duplicado) {
        throw new ConflictException(
          `Ya existe otra entidad con el nombre "${dto.nombre.trim()}"`,
        );
      }
    }

    const actualizada = await this.prisma.bancoCooperativa.update({
      where: { id },
      data: {
        ...(dto.nombre ? { nombre: dto.nombre.trim() } : {}),
        ...(dto.tipo ? { tipo: dto.tipo } : {}),
        ...(dto.activo !== undefined ? { activo: dto.activo } : {}),
      },
    });

    return {
      mensaje: `Entidad "${actualizada.nombre}" actualizada exitosamente.`,
      entidad: actualizada,
    };
  }

  /**
   * Desactivar o eliminar una entidad financiera
   */
  async eliminarBancoCooperativa(id: string) {
    const entidad = await this.prisma.bancoCooperativa.findUnique({
      where: { id },
      include: {
        _count: { select: { transacciones: true } },
      },
    });

    if (!entidad) {
      throw new NotFoundException('Entidad financiera no encontrada');
    }

    if (entidad._count.transacciones > 0) {
      const desactivada = await this.prisma.bancoCooperativa.update({
        where: { id },
        data: { activo: false },
      });
      return {
        mensaje: `La entidad cuenta con ${entidad._count.transacciones} transacción(es) histórica(s). Se ha desactivado para proteger la auditoría contable.`,
        desactivada: true,
        entidad: desactivada,
      };
    }

    await this.prisma.bancoCooperativa.delete({
      where: { id },
    });

    return {
      mensaje: `Entidad "${entidad.nombre}" eliminada exitosamente.`,
      id,
    };
  }
}
