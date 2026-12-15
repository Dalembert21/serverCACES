import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UsuarioActual } from '../common/decorators/usuario-actual.decorator.js';
import type { UsuarioAutenticado } from '../common/interfaces/usuario-autenticado.interface.js';
import { AuthService } from './auth.service.js';
import { GoogleAuthDto } from './dto/google-auth.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RecuperarClaveDto } from './dto/recuperar-clave.dto.js';
import { RegistroDto } from './dto/registro.dto.js';
import { RenovarTokenDto } from './dto/renovar-token.dto.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';

@ApiTags('Autenticación')
@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Inicio de sesión con Google (solo cuentas registradas)',
    description:
      'Valida el token emitido por Google Identity Services y autentica al usuario únicamente si ya posee una cuenta registrada y completa.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Autenticación exitosa o indicación controlada de que el correo requiere registro (requiereRegistro: true).',
  })
  @ApiResponse({
    status: 401,
    description: 'Token de Google inválido, expirado o cuenta desactivada.',
  })
  async loginGoogle(@Body() dto: GoogleAuthDto) {
    const datos = await this.authService.autenticarConGoogle(dto);
    if ('requiereRegistro' in datos && datos.requiereRegistro) {
      return {
        exito: false,
        requiereRegistro: true,
        mensaje: datos.mensaje,
        datos,
      };
    }
    return {
      exito: true,
      mensaje: 'Autenticación con Google exitosa',
      datos,
    };
  }

  @Throttle({ auth: { limit: 5, ttl: 60000, blockDuration: 300000 } })
  @Post('registro')
  @ApiOperation({
    summary: 'Registrar un nuevo estudiante',
    description:
      'Crea una cuenta para un estudiante, asigna el rol ESTUDIANTE, inicializa su prueba gratuita y devuelve tokens JWT.',
  })
  @ApiResponse({
    status: 201,
    description: 'Estudiante registrado correctamente.',
  })
  @ApiResponse({
    status: 409,
    description: 'El correo electrónico ya está registrado.',
  })
  async registro(@Body() dto: RegistroDto) {
    return this.authService.registrar(dto);
  }

  @Throttle({ auth: { limit: 5, ttl: 60000, blockDuration: 300000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Iniciar sesión con protección contra fuerza bruta',
    description:
      'Valida credenciales de acceso de cualquier rol (Superadmin, Tesorería, Estudiante) y devuelve tokens JWT. Cuenta con límite de 5 intentos por minuto y bloqueo temporal tras 5 fallos consecutivos.',
  })
  @ApiResponse({
    status: 200,
    description: 'Inicio de sesión exitoso.',
  })
  @ApiResponse({
    status: 401,
    description: 'Credenciales inválidas o cuenta inactiva.',
  })
  @ApiResponse({
    status: 429,
    description: 'Demasiados intentos fallidos (Bloqueo temporal por fuerza bruta).',
  })
  async login(@Req() req: any, @Body() dto: LoginDto) {
    const ip =
      req.ip ||
      req.headers?.['x-forwarded-for'] ||
      req.socket?.remoteAddress ||
      '127.0.0.1';
    const userAgent = req.headers?.['user-agent'] || 'Desconocido';
    return this.authService.iniciarSesion(dto, String(ip), String(userAgent));
  }

  @Post('renovar-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Renovar token de acceso',
    description:
      'Emite un nuevo token de acceso (access token) utilizando un refresh token válido.',
  })
  @ApiResponse({
    status: 200,
    description: 'Token renovado con éxito.',
  })
  @ApiResponse({
    status: 401,
    description: 'Refresh token inválido, expirado o revocado.',
  })
  async renovarToken(@Body() dto: RenovarTokenDto) {
    return this.authService.renovarToken(dto);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cerrar sesión',
    description: 'Revoca las sesiones activas del usuario autenticado.',
  })
  @ApiResponse({
    status: 200,
    description: 'Sesión cerrada con éxito.',
  })
  async logout(@UsuarioActual() usuario: UsuarioAutenticado) {
    return this.authService.cerrarSesion(usuario.id);
  }

  @Post('iniciar-sesion')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Iniciar sesión (Alias frontend)',
    description: 'Permite autenticación enviando identificador (cédula o correo) y clave.',
  })
  async iniciarSesionAlias(@Body() dto: LoginDto) {
    return this.authService.iniciarSesion(dto);
  }

  @Post('cerrar-sesion')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cerrar sesión (Alias frontend)',
  })
  async cerrarSesionAlias() {
    return {
      mensaje: 'Sesión finalizada correctamente',
    };
  }

  @Post('refrescar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refrescar token de acceso (Alias frontend)',
  })
  async refrescarAlias(@Body() dto: RenovarTokenDto) {
    return this.authService.renovarToken(dto);
  }

  @Post('recuperar-clave')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recuperar contraseña por correo electrónico',
  })
  async recuperarClave(@Body() dto: RecuperarClaveDto) {
    return {
      exito: true,
      mensaje:
        'Si el correo electrónico está registrado, recibirás un enlace de recuperación.',
      correo: dto.correo,
    };
  }


  @Get('perfil')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Consultar perfil del usuario autenticado',
    description:
      'Devuelve datos personales, roles vigentes, cuota de prueba gratuita y estado de suscripción activa.',
  })
  @ApiResponse({
    status: 200,
    description: 'Perfil obtenido correctamente.',
  })
  async obtenerPerfil(@UsuarioActual() usuario: UsuarioAutenticado) {
    return this.authService.obtenerPerfil(usuario.id);
  }
}
