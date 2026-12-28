/**
 * Script para crear la enfermera inicial
 * Ejecutar con: npx ts-node src/scripts/createEnfermera.ts
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Enfermera from '../models/Enfermera';
import { connectDB } from '../config/database';

dotenv.config();

const createEnfermera = async () => {
  try {
    await connectDB();

    const data = {
      email: 'enfermera@nutrabiotics.com',
      password: 'Enfermera2024!',
      nombre: 'María',
      apellido: 'González',
      cargo: 'Enfermera',
      activo: true
    };

    const existing = await Enfermera.findOne({ email: data.email });
    if (existing) {
      console.log('La enfermera ya existe en la base de datos');
      await mongoose.connection.close();
      return;
    }

    const enfermera = new Enfermera(data);
    await enfermera.save();

    console.log('Enfermera creada exitosamente');
    console.log('Email:', data.email);
    console.log('Password:', data.password);
    console.log('Nombre:', `${data.nombre} ${data.apellido}`);

    await mongoose.connection.close();
    process.exit(0);
  } catch (error: any) {
    console.error('Error al crear enfermera:', error.message);
    await mongoose.connection.close();
    process.exit(1);
  }
};

createEnfermera();
