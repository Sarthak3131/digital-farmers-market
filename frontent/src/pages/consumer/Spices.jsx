import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function SpicesPage() {
  return (
    <CatalogLayout
      fixedCategory="Spices"
      title="Aromatic Farm Spices"
      subtitle="Sun-dried whole spice pods, stone-ground powders, and authentic farm-grown seasonings."
      icon="🌶️"
      showCategoryTabs={false}
    />
  );
}
