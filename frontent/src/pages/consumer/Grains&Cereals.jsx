import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function GrainsAndCereals() {
  return (
    <CatalogLayout
      fixedCategory="Grains"
      title="Grains & Farm Cereals"
      subtitle="Pure whole grains, organic rice varieties, pulses, and nutrient-dense harvest staples."
      icon="🌾"
      showCategoryTabs={false}
    />
  );
}
