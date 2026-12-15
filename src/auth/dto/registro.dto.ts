import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';
import {
  EsCedulaEcuatoriana,
  EsClaveSegura,
  EsCorreoCoherente,
  EsNombrePersona,
} from '../../common/index.js';

export class RegistroDto {
  @ApiProperty({
    example: 'estudiante@caces-prep.ec',
    description: 'Correo electrónico del estudiante para inicio de sesión',
  })
  @IsEmail({}, { message: 'El formato del correo electrónico no es válido' })
  @IsNotEmpty({ message: 'El correo electrónico es obligatorio' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toLowerCase().trim() : value,
  )
  @EsCorreoCoherente({
    message: 'El correo electrónico no es coherente o contiene caracteres no permitidos',
  })
  correo: string;

  @ApiProperty({
    example: 'CacesSeguro2026!',
    description: 'Contraseña de acceso (mínimo 8 caracteres con letras y números)',
    required: false,
    minLength: 8,
  })
  @IsOptional()
  @IsString({ message: 'La contraseña debe ser una cadena de texto' })
  @MinLength(8, { message: 'La contraseña debe tener al menos 8 caracteres' })
  @EsClaveSegura({
    message: 'La contraseña no puede consistir únicamente en puntos o caracteres repetidos. Debe incluir letras y números.',
  })
  contrasena?: string;

  @ApiProperty({
    example: 'CacesSeguro2026!',
    description: 'Clave de acceso enviada desde el frontend',
    required: false,
    minLength: 8,
  })
  @IsOptional()
  @IsString({ message: 'La clave debe ser una cadena de texto' })
  @MinLength(8, { message: 'La clave debe tener al menos 8 caracteres' })
  @EsClaveSegura({
    message: 'La clave no puede consistir únicamente en puntos o caracteres repetidos. Debe incluir letras y números.',
  })
  clave?: string;

  @ApiProperty({
    example: 'Carlos Alberto Moreira',
    description: 'Nombre y apellido del estudiante',
    required: false,
  })
  @IsOptional()
  @IsString({ message: 'El nombre completo debe ser una cadena de texto' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @EsNombrePersona({
    message: 'El nombre completo solo debe contener letras válidas sin números ni puntos',
  })
  nombreCompleto?: string;

  @ApiProperty({
    example: 'Carlos',
    description: 'Nombre del estudiante',
    required: true,
  })
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @IsString({ message: 'El nombre debe ser una cadena de texto' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @EsNombrePersona({
    message: 'El nombre solo debe contener letras válidas (mínimo 2 letras) sin números ni puntos',
  })
  nombre: string;

  @ApiProperty({
    example: 'Moreira',
    description: 'Apellido del estudiante',
    required: true,
  })
  @IsNotEmpty({ message: 'El apellido es obligatorio' })
  @IsString({ message: 'El apellido debe ser una cadena de texto' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @EsNombrePersona({
    message: 'El apellido solo debe contener letras válidas (mínimo 2 letras) sin números ni puntos',
  })
  apellido: string;

  @ApiProperty({
    example: '1710034065',
    description: 'Cédula de identidad ecuatoriana válida (10 dígitos)',
    required: true,
  })
  @IsNotEmpty({ message: 'La cédula de identidad es obligatoria' })
  @IsString({ message: 'La cédula debe ser una cadena de texto' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @EsCedulaEcuatoriana({
    message: 'La cédula de identidad ecuatoriana no es válida',
  })
  cedula: string;

  @ApiProperty({
    example: 'prog-medicina',
    description: 'Especialidad académica CACES seleccionada obligatoriamente al registrarse',
    required: true,
  })
  @IsNotEmpty({ message: 'Debes seleccionar el programa académico o especialidad CACES que vas a estudiar' })
  @IsString({ message: 'El programa debe ser una cadena de texto' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  programaInicialId: string;

  @ApiProperty({
    example: '1',
    description: 'ID del plan seleccionado al registrarse (Plan de Prueba 3 días o Plan Pro)',
    required: true,
  })
  @IsNotEmpty({ message: 'Debes seleccionar un plan (Plan de Prueba o Plan Pro) para registrarte' })
  @Transform(({ value }: { value: unknown }) =>
    value !== undefined && value !== null ? String(value).trim() : value,
  )
  @IsString({ message: 'El plan seleccionado debe ser válido' })
  planInicialId: string;
}
