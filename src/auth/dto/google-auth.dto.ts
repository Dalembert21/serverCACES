import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class GoogleAuthDto {
  @ApiProperty({
    example: 'eyJhbGciOiJSUzI1NiIsImtpZCI6Ij...',
    description: 'ID Token JWT entregado por Google Identity Services (GIS)',
    required: false,
  })
  @IsOptional()
  @IsString({ message: 'El token de Google debe ser una cadena de texto' })
  token?: string;

  @ApiPropertyOptional({
    example: 'eyJhbGciOiJSUzI1NiIsImtpZCI6Ij...',
    description: 'Alias opcional del ID Token JWT entregado por Google Identity Services (GIS)',
  })
  @IsOptional()
  @IsString({ message: 'El idToken de Google debe ser una cadena de texto' })
  idToken?: string;
}
