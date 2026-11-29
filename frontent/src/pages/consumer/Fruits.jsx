import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function Fruits() {
  return (
    <CatalogLayout
      fixedCategory="Fruits"
      title="Fresh Seasonal Fruits"
      subtitle="Tree-ripened orchard fruits bursting with natural sweetness and essential nutrients."
      icon="🍎"
      showCategoryTabs={false}
    />
  );
}
