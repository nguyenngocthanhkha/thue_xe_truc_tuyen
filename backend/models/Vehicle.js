const mongoose = require('mongoose');

const vehicleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    brand: { type: String, required: true, trim: true },
    licensePlate: { type: String, required: true, unique: true, trim: true, uppercase: true },
    seats: { type: Number, required: true, min: 2 },
    transmission: { type: String, enum: ['manual', 'automatic'], default: 'automatic' },
    fuelType: { type: String, enum: ['petrol', 'diesel', 'electric', 'hybrid'], default: 'petrol' },
    pricePerDay: { type: Number, required: true, min: 0 },
    images: [{ type: String }],
    description: { type: String },
    location: { type: String, trim: true },

    // available: cho thuê, maintenance: bảo trì, hidden: ẩn khỏi trang tìm kiếm
    status: { type: String, enum: ['available', 'maintenance', 'hidden'], default: 'available' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Vehicle', vehicleSchema);