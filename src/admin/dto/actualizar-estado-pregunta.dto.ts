import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty } from 'class-validator';

export class ActualizarEstadoPreguntaDto {
  @ApiProperty({
    example: 'PUBLICADA',
    enum: ['BORRADOR', 'PUBLICADA'],
    description: 'Nuevo estado de la pregunta (BORRADOR o PUBLICADA)',
  })
  @IsNotEmpty({ message: 'El estado es obligatorio' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toUpperCase().trim() : value,
  )
  @IsEnum(['BORRADOR', 'PUBLICADA'], {
    message: 'El estado debe ser BORRADOR o PUBLICADA',
  })
  estado: string;
}
