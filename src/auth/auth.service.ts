import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { RolNombre } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  validarCedulaEcuatoriana,
  validarClaveSegura,
  validarNombrePersona,
} from '../common/index.js';
import { GoogleAuthDto } from './dto/google-auth.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RegistroDto } from './dto/registro.dto.js';
import { RenovarTokenDto } from './dto/renovar-token.dto.js';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  // Control de fuerza bruta en memoria por identificador (correo o cédula)
  private readonly intentosFallidos = new Map<
    string,
    { contador: number; primerIntento: number; bloqueadoHasta?: number }
  >();
  private readonly MAX_INTENTOS_FALLIDOS = 5;
  private readonly VENTANA_TIEMPO_MS = 15 * 60 * 1000; // 15 minutos de ventana
  private readonly DURACION_BLOQUEO_MS = 15 * 60 * 1000; // 15 minutos de bloqueo

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    @Optional() private auditoriaService?: AuditoriaService,
  ) {}

  /**
   * Registro público de nuevos estudiantes
   */
  async registrar(dto: RegistroDto) {
    const correo = dto.correo.toLowerCase().trim();

    // Validación obligatoria y rigurosa de cédula ecuatoriana
    const cedulaLimpia = dto.cedula?.trim();
    if (!cedulaLimpia) {
      throw new BadRequestException('La cédula de identidad es obligatoria');
    }
    const valCedula = validarCedulaEcuatoriana(cedulaLimpia);
    if (!valCedula.esValida) {
      throw new BadRequestException(
        valCedula.motivo || 'La cédula de identidad no es válida',
      );
    }

    // Validación obligatoria de nombre y apellido reales
    const nombreLimpio = dto.nombre?.trim();
    if (!nombreLimpio) {
      throw new BadRequestException('El nombre es obligatorio');
    }
    const valNombre = validarNombrePersona(nombreLimpio);
    if (!valNombre.esValido) {
      throw new BadRequestException(
        valNombre.motivo || 'El nombre ingresado no es válido',
      );
    }

    const apellidoLimpio = dto.apellido?.trim();
    if (!apellidoLimpio) {
      throw new BadRequestException('El apellido es obligatorio');
    }
    const valApellido = validarNombrePersona(apellidoLimpio);
    if (!valApellido.esValido) {
      throw new BadRequestException(
        valApellido.motivo || 'El apellido ingresado no es válido',
      );
    }

    const usuarioExistente = await this.prisma.usuario.findFirst({
      where: {
        OR: [
          { correo: { equals: correo, mode: 'insensitive' } },
          ...(dto.cedula ? [{ cedula: dto.cedula.trim() }] : []),
        ],
      },
    });

    // Permitir completar el registro si existía un registro previo incompleto creado solo por Google (sin cédula ni clave)
    let usuarioStubIncompleto: typeof usuarioExistente = null;
    if (usuarioExistente) {
      const coincideCorreo =
        usuarioExistente.correo.toLowerCase().trim() === correo;
      const esStubGoogleIncompleto =
        coincideCorreo &&
        !usuarioExistente.cedula &&
        !usuarioExistente.contrasenaHash &&
        usuarioExistente.proveedorAuth === 'google';

      if (esStubGoogleIncompleto) {
        if (dto.cedula) {
          const otraCedula = await this.prisma.usuario.findFirst({
            where: {
              cedula: dto.cedula.trim(),
              NOT: { id: usuarioExistente.id },
            },
          });
          if (otraCedula) {
            throw new ConflictException(
              'El número de cédula de identidad ya se encuentra registrado en el sistema.',
            );
          }
        }
        usuarioStubIncompleto = usuarioExistente;
      } else if (coincideCorreo) {
        throw new ConflictException(
          'El correo electrónico ya se encuentra registrado. Por favor, inicia sesión con tus credenciales o solicita la recuperación de tu contraseña.',
        );
      } else {
        throw new ConflictException(
          'El número de cédula de identidad ya se encuentra registrado en el sistema.',
        );
      }
    }

    const passwordPlano = dto.contrasena || dto.clave;
    if (!passwordPlano) {
      throw new BadRequestException('Debe ingresar una contraseña');
    }

    const valClave = validarClaveSegura(passwordPlano);
    if (!valClave.esValida) {
      throw new BadRequestException(
        valClave.motivo || 'La contraseña no cumple con los requisitos de seguridad',
      );
    }

    const salt = await bcrypt.genSalt(10);
    const contrasenaHash = await bcrypt.hash(passwordPlano, salt);

    // Obtener o asegurar rol ESTUDIANTE
    const rolEstudiante = await this.prisma.rol.findUnique({
      where: { nombre: RolNombre.ESTUDIANTE },
    });

    if (!rolEstudiante) {
      throw new BadRequestException(
        'El rol de estudiante no se encuentra configurado en la base de datos',
      );
    }

    const nombreCompleto =
      dto.nombreCompleto?.trim() ||
      [dto.nombre?.trim(), dto.apellido?.trim()].filter(Boolean).join(' ') ||
      'Estudiante CACES';

    // Resolver programa académico inicial de forma obligatoria (nunca asignar uno por defecto silenciosamente)
    const programaSolicitado = String(dto.programaInicialId ?? '').trim();
    if (!programaSolicitado) {
      throw new BadRequestException(
        'Debes seleccionar el programa académico o especialidad CACES que vas a estudiar.',
      );
    }

    const progNum = Number(programaSolicitado);
    const prog = await this.prisma.programaAcademico.findFirst({
      where: {
        activo: true,
        OR: [
          ...(isNaN(progNum) ? [] : [{ id: progNum }]),
          { nombre: { equals: programaSolicitado, mode: 'insensitive' } },
          { nombre: { contains: programaSolicitado.replace(/^(prog-|caces-)/i, ''), mode: 'insensitive' } },
        ],
      },
    });
    if (!prog) {
      throw new BadRequestException(
        'El programa académico seleccionado no es válido o no está disponible.',
      );
    }
    const programaActivoId = prog.id;

    // Resolver plan de suscripción: si no se envía, asignar automáticamente el Plan de Prueba gratuito (3 días)
    const planSolicitado = String(dto.planInicialId ?? '').trim();
    let planSeleccionado = null;

    if (planSolicitado) {
      const planNum = Number(planSolicitado);
      planSeleccionado = await this.prisma.planSuscripcion.findFirst({
        where: {
          activo: true,
          OR: [
            ...(isNaN(planNum) ? [] : [{ id: planNum }]),
            { nombre: { equals: planSolicitado, mode: 'insensitive' } },
          ],
        },
      });
    } else {
      planSeleccionado = await this.prisma.planSuscripcion.findFirst({
        where: {
          activo: true,
          precioDolares: 0,
        },
        orderBy: { id: 'asc' },
      });
    }

    if (!planSeleccionado) {
      throw new BadRequestException(
        'El plan seleccionado no es válido o no está disponible.',
      );
    }

    const esPlanPago = Number(planSeleccionado.precioDolares) > 0;
    const diasVigencia = esPlanPago
      ? (planSeleccionado.duracionDiasVigencia || 30)
      : (planSeleccionado.duracionDiasVigencia || 3);
    const estadoSuscripcionInicial = esPlanPago ? 'PENDIENTE_PAGO' : 'ACTIVA';

    // Creación transaccional (o actualización de stub incompleto previo): Usuario + Rol + Suscripción
    const nuevoUsuario = await this.prisma.$transaction(async (tx) => {
      const usuario = usuarioStubIncompleto
        ? await tx.usuario.update({
            where: { id: usuarioStubIncompleto.id },
            data: {
              cedula: dto.cedula?.trim() || null,
              nombre: dto.nombre?.trim() || usuarioStubIncompleto.nombre,
              apellido: dto.apellido?.trim() || usuarioStubIncompleto.apellido,
              nombreCompleto,
              contrasenaHash,
              programaActivoId,
            },
          })
        : await tx.usuario.create({
            data: {
              correo,
              cedula: dto.cedula?.trim() || null,
              nombre: dto.nombre?.trim() || null,
              apellido: dto.apellido?.trim() || null,
              nombreCompleto,
              contrasenaHash,
              programaActivoId,
              proveedorAuth: 'local',
              correoVerificado: false,
            },
          });

      if (!usuarioStubIncompleto) {
        await tx.usuarioRol.create({
          data: {
            usuarioId: usuario.id,
            rolId: rolEstudiante.id,
          },
        });

        const expiraEn = new Date();
        expiraEn.setDate(expiraEn.getDate() + diasVigencia);

        await tx.suscripcionUsuario.create({
          data: {
            usuarioId: usuario.id,
            planId: planSeleccionado.id,
            estado: estadoSuscripcionInicial,
            iniciaEn: new Date(),
            expiraEn,
            preguntasGratisConsumidas: 0,
            simuladoresGratisConsumidos: 0,
          },
        });
      }

      return usuario;
    });

    const roles = [RolNombre.ESTUDIANTE];
    const tokens = await this.generarYGuardarTokens(
      nuevoUsuario.id,
      nuevoUsuario.correo,
      roles,
    );

    const nombresDivididos = nuevoUsuario.nombreCompleto.split(' ');
    const primerNombre = nuevoUsuario.nombre || nombresDivididos[0] || 'Estudiante';
    const apellidos = nuevoUsuario.apellido || nombresDivididos.slice(1).join(' ') || '';

    const usuarioFormateado = {
      id: nuevoUsuario.id,
      cedula: nuevoUsuario.cedula || undefined,
      nombre: primerNombre,
      apellido: apellidos,
      nombreCompleto: nuevoUsuario.nombreCompleto,
      correo: nuevoUsuario.correo,
      rol: 'estudiante',
      roles,
      programaActivoId: nuevoUsuario.programaActivoId || dto.programaInicialId,
      estadoPlan: estadoSuscripcionInicial,
      fechaRegistro: (nuevoUsuario.creadoEn || new Date()).toISOString(),
    };

    return {
      usuario: usuarioFormateado,
      tokens,
      tokenAcceso: tokens.accessToken,
      tokenRefresco: tokens.refreshToken,
      requiereValidacionPago: esPlanPago,
      planSeleccionado: {
        id: planSeleccionado.id,
        nombre: planSeleccionado.nombre,
        precioDolares: Number(planSeleccionado.precioDolares),
        duracionDiasVigencia: diasVigencia,
        estado: estadoSuscripcionInicial,
      },
    };
  }

  /**
   * Inicio de sesión de usuarios existentes con protección contra fuerza bruta y auditoría
   */
  async iniciarSesion(
    dto: LoginDto,
    ipOrigen = '127.0.0.1',
    agente = 'Desconocido',
  ) {
    const identificador = (dto.identificador || dto.correo || '').trim();
    const passwordPlano = dto.contrasena || dto.clave;

    if (!identificador) {
      throw new BadRequestException('Debe ingresar su correo o cédula');
    }

    if (!passwordPlano) {
      throw new BadRequestException('Debe ingresar su contraseña');
    }

    const claveRastreo = identificador.toLowerCase();
    const ahora = Date.now();

    // 1. Verificar si la cuenta/identificador se encuentra en bloqueo temporal por fuerza bruta
    const intentoActual = this.intentosFallidos.get(claveRastreo);
    if (intentoActual?.bloqueadoHasta && intentoActual.bloqueadoHasta > ahora) {
      const minutosRestantes = Math.max(
        1,
        Math.ceil((intentoActual.bloqueadoHasta - ahora) / 60000),
      );

      await this.auditoriaService?.registrarAccesoSeguridad({
        correoIngresado: identificador,
        eventoSeguridad: 'BLOQUEO_FUERZA_BRUTA_ACTIVO',
        accesoPermitido: false,
        detalleObservacion: `Acceso denegado: cuenta temporalmente bloqueada. Tiempo restante: ${minutosRestantes} minuto(s).`,
        direccionIpOrigen: ipOrigen,
        agenteDispositivo: agente,
      });

      throw new HttpException(
        {
          exito: false,
          codigoError: 'CUENTA_BLOQUEADA_TEMPORALMENTE',
          mensaje: `Demasiados intentos fallidos. Por seguridad, el acceso a esta cuenta ha sido bloqueado temporalmente. Intente nuevamente en ${minutosRestantes} minuto(s).`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 2. Buscar usuario en base de datos
    const usuario = await this.prisma.usuario.findFirst({
      where: {
        OR: [
          { correo: identificador.toLowerCase() },
          { cedula: identificador },
        ],
      },
      include: {
        roles: {
          include: {
            rol: true,
          },
        },
      },
    });

    if (!usuario) {
      await this.auditoriaService?.registrarAccesoSeguridad({
        correoIngresado: identificador,
        eventoSeguridad: 'LOGIN_FALLIDO_USUARIO_INEXISTENTE',
        accesoPermitido: false,
        detalleObservacion: 'Identificador no registrado en la plataforma.',
        direccionIpOrigen: ipOrigen,
        agenteDispositivo: agente,
      });
      throw new UnauthorizedException('Credenciales inválidas');
    }

    if (!usuario.activo) {
      await this.auditoriaService?.registrarAccesoSeguridad({
        usuarioId: usuario.id,
        correoIngresado: identificador,
        eventoSeguridad: 'LOGIN_FALLIDO_CUENTA_DESACTIVADA',
        accesoPermitido: false,
        detalleObservacion: 'Intento de inicio de sesión en cuenta desactivada.',
        direccionIpOrigen: ipOrigen,
        agenteDispositivo: agente,
      });
      throw new UnauthorizedException('La cuenta se encuentra desactivada');
    }

    if (!usuario.contrasenaHash) {
      throw new UnauthorizedException(
        'Esta cuenta fue registrada mediante Google. Por favor, inicia sesión con el botón de Google.',
      );
    }

    // 3. Verificación criptográfica de contraseña
    const contrasenaValida = await bcrypt.compare(
      passwordPlano,
      usuario.contrasenaHash,
    );

    if (!contrasenaValida) {
      // Registrar intento fallido
      let registro = this.intentosFallidos.get(claveRastreo);
      if (
        !registro ||
        ahora - registro.primerIntento > this.VENTANA_TIEMPO_MS
      ) {
        registro = { contador: 1, primerIntento: ahora };
      } else {
        registro.contador += 1;
      }

      // Si alcanzó el umbral de fuerza bruta, bloquear la cuenta por 15 minutos
      if (registro.contador >= this.MAX_INTENTOS_FALLIDOS) {
        registro.bloqueadoHasta = ahora + this.DURACION_BLOQUEO_MS;
        this.intentosFallidos.set(claveRastreo, registro);

        await this.auditoriaService?.registrarAccesoSeguridad({
          usuarioId: usuario.id,
          correoIngresado: identificador,
          eventoSeguridad: 'CUENTA_BLOQUEADA_FUERZA_BRUTA',
          accesoPermitido: false,
          detalleObservacion: `Cuenta bloqueada por 15 minutos tras ${registro.contador} intentos erróneos consecutivos.`,
          direccionIpOrigen: ipOrigen,
          agenteDispositivo: agente,
        });

        throw new HttpException(
          {
            exito: false,
            codigoError: 'CUENTA_BLOQUEADA_TEMPORALMENTE',
            mensaje:
              'Ha superado el límite de 5 intentos fallidos consecutivos. Por motivos de seguridad, su cuenta ha sido bloqueada temporalmente durante 15 minutos.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      this.intentosFallidos.set(claveRastreo, registro);
      const restantes = this.MAX_INTENTOS_FALLIDOS - registro.contador;

      await this.auditoriaService?.registrarAccesoSeguridad({
        usuarioId: usuario.id,
        correoIngresado: identificador,
        eventoSeguridad: 'LOGIN_FALLIDO_CONTRASENA_ERRONEA',
        accesoPermitido: false,
        detalleObservacion: `Contraseña incorrecta. Intento ${registro.contador} de ${this.MAX_INTENTOS_FALLIDOS}.`,
        direccionIpOrigen: ipOrigen,
        agenteDispositivo: agente,
      });

      throw new UnauthorizedException(
        `Credenciales inválidas. Le quedan ${restantes} intento(s) antes del bloqueo temporal.`,
      );
    }

    // 4. Inicio de sesión exitoso: reiniciar contador de fallos
    this.intentosFallidos.delete(claveRastreo);

    await this.auditoriaService?.registrarAccesoSeguridad({
      usuarioId: usuario.id,
      correoIngresado: identificador,
      eventoSeguridad: 'LOGIN_EXITOSO',
      accesoPermitido: true,
      detalleObservacion: 'Autenticación con contraseña válida.',
      direccionIpOrigen: ipOrigen,
      agenteDispositivo: agente,
    });

    const roles = usuario.roles.map((r) => r.rol.nombre);
    const tokens = await this.generarYGuardarTokens(
      usuario.id,
      usuario.correo,
      roles,
    );

    const esAdmin =
      roles.includes(RolNombre.SUPERADMIN) ||
      roles.includes(RolNombre.ADMIN) ||
      roles.includes(RolNombre.TESORERIA);
    const rolFront = esAdmin ? 'administrador_academico' : (roles[0]?.toLowerCase() || 'estudiante');

    const nombresDivididos = usuario.nombreCompleto.split(' ');
    const primerNombre = usuario.nombre || nombresDivididos[0] || 'Usuario';
    const apellidos = usuario.apellido || nombresDivididos.slice(1).join(' ') || '';

    const usuarioFormateado = {
      id: usuario.id,
      cedula: usuario.cedula || undefined,
      nombre: primerNombre,
      apellido: apellidos,
      nombreCompleto: usuario.nombreCompleto,
      correo: usuario.correo,
      rol: rolFront,
      roles,
      programaActivoId: usuario.programaActivoId || 'prog-medicina',
      fechaRegistro: (usuario.creadoEn || new Date()).toISOString(),
    };

    return {
      usuario: usuarioFormateado,
      tokens,
      tokenAcceso: tokens.accessToken,
      tokenRefresco: tokens.refreshToken,
    };
  }

  /**
   * Renovación de token de acceso mediante refresh token
   */
  async renovarToken(dto: RenovarTokenDto) {
    const refreshSecret = this.configService.get<string>(
      'auth.jwtRefreshSecret',
    );

    let payload: { sub: string; correo: string; roles: string[] };
    try {
      payload = this.jwtService.verify(dto.refreshToken, {
        secret: refreshSecret,
      });
    } catch {
      throw new UnauthorizedException(
        'El token de refresco es inválido o expiró',
      );
    }

    // Validar token en la tabla de sesiones activas
    const sesion = await this.prisma.sesionAutenticacion.findFirst({
      where: {
        usuarioId: payload.sub,
        tokenHash: dto.refreshToken,
        revocado: false,
        expiraEn: {
          gt: new Date(),
        },
      },
    });

    if (!sesion) {
      throw new UnauthorizedException(
        'La sesión no es válida, ha sido revocada o expiró',
      );
    }

    // Generar nuevo access token
    const jwtSecret = this.configService.get<string>('auth.jwtSecret');
    const jwtExpiresIn = this.configService.get<string>(
      'auth.jwtExpiresIn',
      '1d',
    );

    const nuevoAccessToken = this.jwtService.sign(
      {
        sub: payload.sub,
        correo: payload.correo,
        roles: payload.roles,
      },
      {
        secret: jwtSecret,
        expiresIn: jwtExpiresIn as any,
      },
    );

    return {
      accessToken: nuevoAccessToken,
    };
  }

  /**
   * Cierre de sesión y revocación de tokens
   */
  async cerrarSesion(usuarioId: string) {
    await this.prisma.sesionAutenticacion.updateMany({
      where: {
        usuarioId,
        revocado: false,
      },
      data: {
        revocado: true,
      },
    });

    return {
      mensaje: 'Sesión cerrada correctamente',
    };
  }

  /**
   * Obtener perfil detallado del usuario autenticado
   */
  async obtenerPerfil(usuarioId: string) {
    const usuario = await this.prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: {
        id: true,
        correo: true,
        nombre: true,
        apellido: true,
        nombreCompleto: true,
        tipoIdentificacion: true,
        cedula: true,
        programaActivoId: true,
        googleId: true,
        proveedorAuth: true,
        telefonoContacto: true,
        activo: true,
        correoVerificado: true,
        creadoEn: true,
        roles: {
          select: {
            rol: {
              select: {
                nombre: true,
                descripcion: true,
              },
            },
          },
        },
        suscripciones: {
          where: {
            estado: 'ACTIVA',
          },
          orderBy: {
            expiraEn: 'desc',
          },
          take: 1,
          select: {
            id: true,
            estado: true,
            iniciaEn: true,
            expiraEn: true,
            preguntasGratisConsumidas: true,
            simuladoresGratisConsumidos: true,
            plan: {
              select: {
                id: true,
                nombre: true,
                accesoSimuladoresIlimitados: true,
                accesoAnaliticaAvanzada: true,
              },
            },
          },
        },
      },
    });

    if (!usuario) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const suscripcionActiva = usuario.suscripciones[0] || null;

    return {
      ...usuario,
      roles: usuario.roles.map((r) => r.rol.nombre),
      suscripcionActiva,
      pruebaGratuita: {
        preguntasConsumidas: suscripcionActiva?.preguntasGratisConsumidas ?? 0,
        simuladoresConsumidos:
          suscripcionActiva?.simuladoresGratisConsumidos ?? 0,
      },
    };
  }

  /**
   * Autenticación con Google Identity Services (GIS)
   * Login y Registro unificado en un solo paso
   */
  async autenticarConGoogle(dto: GoogleAuthDto) {
    const tokenGoogle = dto.token || dto.idToken;
    if (!tokenGoogle) {
      throw new BadRequestException('El token de Google es requerido');
    }

    const googleClientId =
      this.configService.get<string>('auth.googleClientId') ||
      process.env.GOOGLE_CLIENT_ID;

    let payload: any;
    try {
      const googleClient = new OAuth2Client(googleClientId);
      if (tokenGoogle.split('.').length === 3) {
        const ticket = await googleClient.verifyIdToken({
          idToken: tokenGoogle,
          audience: googleClientId,
        });
        payload = ticket.getPayload();
      } else {
        const tokenInfo = await googleClient.getTokenInfo(tokenGoogle);
        if (googleClientId && tokenInfo.aud !== googleClientId) {
          throw new UnauthorizedException('El token de Google no corresponde a esta aplicación');
        }
        const respuestaPerfil = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${tokenGoogle}` },
        });
        if (!respuestaPerfil.ok) {
          throw new UnauthorizedException('No se pudo obtener el perfil de usuario de Google');
        }
        payload = await respuestaPerfil.json();
      }
    } catch (error: any) {
      this.logger.warn(
        `Error al verificar token de Google: ${error?.message || error}`,
      );
      throw new UnauthorizedException('Token de Google inválido o expirado');
    }

    if (!payload || !payload.email) {
      throw new UnauthorizedException(
        'El token de Google no contiene un correo electrónico válido',
      );
    }

    const { email, sub: googleId } = payload;
    const correoNormalizado = email.toLowerCase().trim();

    // 2. Buscar si el usuario ya existe por Google ID o por Correo
    let usuario = await this.prisma.usuario.findFirst({
      where: {
        OR: [
          { googleId },
          { correo: { equals: correoNormalizado, mode: 'insensitive' } },
        ],
      },
      include: {
        roles: {
          include: {
            rol: true,
          },
        },
      },
    });

    // No se permite iniciar sesión automáticamente con correos no registrados: debe registrarse primero
    if (!usuario) {
      return {
        requiereRegistro: true,
        correo: correoNormalizado,
        mensaje:
          'Este correo electrónico aún no está registrado en AtuRitmo. Por favor, regístrate para crear tu cuenta.',
      };
    }

    if (!usuario.activo) {
      throw new UnauthorizedException('La cuenta se encuentra desactivada');
    }

    const roles = usuario.roles?.map((r: any) => r.rol.nombre) || [
      RolNombre.ESTUDIANTE,
    ];
    const esAdmin =
      roles.includes(RolNombre.SUPERADMIN) ||
      roles.includes(RolNombre.ADMIN) ||
      roles.includes(RolNombre.TESORERIA);

    // Si existía un registro incompleto sin cédula o carrera (no admin), exigir registro completo
    if (!esAdmin && (!usuario.cedula || !usuario.programaActivoId)) {
      return {
        requiereRegistro: true,
        correo: usuario.correo,
        mensaje:
          'Tu cuenta aún no tiene un registro completo en AtuRitmo. Por favor, completa el formulario de registro.',
      };
    }

    // Si existía con correo local pero ahora usa Google, vinculamos su googleId
    const datosActualizar: any = {};
    if (!usuario.googleId) datosActualizar.googleId = googleId;
    if (usuario.proveedorAuth === 'local')
      datosActualizar.proveedorAuth = 'google';

    if (Object.keys(datosActualizar).length > 0) {
      usuario = await this.prisma.usuario.update({
        where: { id: usuario.id },
        data: datosActualizar,
        include: {
          roles: {
            include: {
              rol: true,
            },
          },
        },
      });
    }

    const rolFront = esAdmin
      ? 'administrador_academico'
      : (roles[0]?.toLowerCase() || 'estudiante');

    // 3. Generar Tokens y registrar sesión
    const tokens = await this.generarYGuardarTokens(
      usuario.id,
      usuario.correo,
      roles,
    );
    const tokenAcceso = tokens.accessToken;

    const nombreUsuario =
      usuario.nombre || usuario.nombreCompleto?.split(' ')[0] || 'Estudiante';
    const apellidoUsuario =
      usuario.apellido ||
      usuario.nombreCompleto?.split(' ').slice(1).join(' ') ||
      '';
    const nombreCompleto =
      usuario.nombreCompleto ||
      [nombreUsuario, apellidoUsuario].filter(Boolean).join(' ') ||
      'Estudiante CACES';

    const usuarioFormateado = {
      id: usuario.id,
      cedula: usuario.cedula || null,
      nombre: nombreUsuario,
      apellido: apellidoUsuario,
      nombreCompleto,
      correo: usuario.correo,
      rol: rolFront,
      roles,
      programaActivoId: usuario.programaActivoId || null,
      fechaRegistro: (usuario.creadoEn || new Date()).toISOString(),
    };

    return {
      tokenAcceso,
      tokens,
      usuario: usuarioFormateado,
    };
  }

  /**
   * Utilidad interna para firmar tokens JWT y registrar la sesión en base de datos
   */
  private async generarYGuardarTokens(
    usuarioId: string,
    correo: string,
    roles: string[],
  ) {
    const jwtSecret = this.configService.get<string>('auth.jwtSecret');
    const jwtExpiresIn = this.configService.get<string>(
      'auth.jwtExpiresIn',
      '1d',
    );
    const refreshSecret = this.configService.get<string>(
      'auth.jwtRefreshSecret',
    );
    const refreshExpiresIn = this.configService.get<string>(
      'auth.jwtRefreshExpiresIn',
      '7d',
    );

    const payload = { sub: usuarioId, correo, roles };

    const accessToken = this.jwtService.sign(payload, {
      secret: jwtSecret,
      expiresIn: jwtExpiresIn as any,
    });

    const refreshToken = this.jwtService.sign(payload, {
      secret: refreshSecret,
      expiresIn: refreshExpiresIn as any,
    });

    // Guardar sesión en base de datos (expiración a 7 días)
    const expiraEn = new Date();
    expiraEn.setDate(expiraEn.getDate() + 7);

    await this.prisma.sesionAutenticacion.create({
      data: {
        usuarioId,
        tokenHash: refreshToken,
        expiraEn,
      },
    });

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: jwtExpiresIn,
    };
  }
}
